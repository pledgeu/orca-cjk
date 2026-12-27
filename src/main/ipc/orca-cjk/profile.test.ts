import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { CjkConfig, CjkRun } from '#shared/orca-cjk'
import {
  _resetSecretStoreForTests,
  getSecretStore,
  hasSecretStore,
  setSecretStore,
  type SecretStore
} from '#shared/secure-storage/secret-store'
import { setMainHttpClient } from '../../network/http-client'
import { CjkSettings, parseConfig } from './profile'

let directory: string
let file: string
let previous: SecretStore | undefined
const baseUrl = 'https://old.example.test/v1'
const config: CjkConfig = {
  mode: 'single',
  members: [{ id: 'a', model: 'model', role: '', skillIds: ['legacy'] }],
  editor: { id: 'e', model: 'editor', role: '', skillIds: [] },
  skills: [{ id: 'legacy', name: 'legacy', content: 'legacy' }],
  concurrency: 1,
  maxCalls: 1
}

function noSync(): never {
  throw new Error('This store only supports asynchronous sealing')
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'orca-cjk-profile-'))
  file = join(directory, 'orca-cjk.json')
  previous = hasSecretStore() ? getSecretStore() : undefined
  setSecretStore({
    isEncryptionAvailable: () => false,
    describeProtectionGap: () => null,
    encryptString: noSync,
    decryptString: noSync,
    asyncProtection: {
      isProtectedAsync: async () => true,
      sealAsync: async (text) => Buffer.from(text),
      unsealAsync: async (buffer) => buffer.toString('utf8'),
      describeRefusal: () => ''
    }
  })
})

afterEach(async () => {
  if (previous) {
    setSecretStore(previous)
  } else {
    _resetSecretStoreForTests()
  }
  setMainHttpClient(null)
  await rm(directory, { recursive: true, force: true })
})

async function reopen(): Promise<CjkSettings> {
  const settings = new CjkSettings(directory)
  await settings.load()
  return settings
}

it('preserves legacy sealed credentials and exact backup bytes across a second gateway and restart', async () => {
  const sealed = Buffer.from(
    JSON.stringify({ baseUrl, apiKey: 'old-secret', id: 'default' })
  ).toString('base64')
  const keys = [{ id: 'default', name: 'old', sealed }]
  const original = JSON.stringify({ version: 1, baseUrl, keys, config }, null, 2)
  await writeFile(file, original)
  const settings = await reopen()
  expect(await readFile(`${file}.v1.bak`, 'utf8')).toBe(original)
  expect(settings.profile().config?.skills).toEqual([
    {
      ...config.skills[0],
      digest: '777d90290a75129dbd33a5ac590f4633ec91d0eb381213761c728004961c3320'
    }
  ])
  const other = { baseUrl: 'https://two.example.test', apiKey: 'new-secret' }
  const connected = await settings.connect(other, true, 'second', 'new')
  const reopened = await reopen()
  expect(reopened.profile()).toEqual(connected)
  expect(await reopened.connection()).toEqual({ baseUrl, apiKey: 'old-secret' })
  expect(await reopened.connection('second')).toEqual({
    baseUrl: 'https://two.example.test/v1',
    apiKey: 'new-secret'
  })
  const changed = await reopened.connect(other, true, 'second', 'new')
  expect(changed.keys[1].revision).not.toBe(connected.keys[1].revision)
  const persisted = JSON.parse(await readFile(file, 'utf8'))
  persisted.keys[0].baseUrl = 'https://untrusted.example.test/v1'
  persisted.keys[1].revision = connected.keys[1].revision
  await writeFile(file, JSON.stringify(persisted))
  const tampered = await reopen()
  await expect(tampered.connection()).rejects.toThrow('无法解锁')
  await expect(tampered.connection('second')).rejects.toThrow('无法解锁')
})

it('keeps unprotected credentials in memory and strips extra secret fields from configuration', async () => {
  setSecretStore({ ...getSecretStore(), mockKeychain: () => true })
  const settings = await reopen()
  const temporary = { baseUrl, apiKey: 'session-only-secret' }
  const profile = await settings.connect(temporary, true)
  expect(profile.keyStorage).toBe('session')
  expect(await settings.connection()).toEqual(temporary)
  await settings.saveConfig(parseConfig({ ...config, ...temporary }))
  await expect(
    settings.saveConfig({ ...config, editor: { ...config.editor, role: temporary.apiKey } })
  ).rejects.toThrow('API Key')
  expect(await readFile(file, 'utf8')).not.toContain(temporary.apiKey)
  expect((await reopen()).profile().keys).toEqual([])
  expect(() =>
    parseConfig({ ...config, editor: { ...config.editor, role: 'sk-abcdefghijklmnopqrstuvwxyz' } })
  ).toThrow('API Key')
})

it('refuses to overwrite a damaged profile or conflicting migration backup', async () => {
  await writeFile(file, '{broken')
  await expect(reopen()).rejects.toThrow('无法读取')
  expect(await readFile(file, 'utf8')).toBe('{broken')
  const legacy = JSON.stringify({ version: 1, baseUrl, keys: [] })
  await writeFile(file, legacy)
  await writeFile(`${file}.v1.bak`, 'previous')
  await expect(reopen()).rejects.toThrow('无法备份')
  expect(await readFile(file, 'utf8')).toBe(legacy)
  expect(await readFile(`${file}.v1.bak`, 'utf8')).toBe('previous')
})

it('keeps model observations attached to the right credential through concurrent saves and offline refresh', async () => {
  const settings = await reopen()
  await settings.connect({ baseUrl, apiKey: 'first-secret' }, true)
  await settings.connect({ baseUrl, apiKey: 'other-secret' }, true, 'second', 'other')
  setMainHttpClient({
    proxySession: () => null,
    fetch: async (_, init) =>
      Response.json({
        data: [
          {
            id:
              new Headers(init?.headers).get('authorization') === 'Bearer first-secret'
                ? 'model'
                : 'other'
          }
        ]
      })
  })
  const list = await settings.models()
  await settings.models('second')
  const run: CjkRun = {
    id: 'run',
    seq: 2,
    mode: 'single',
    startedAt: 1,
    status: 'completed',
    calls: 1,
    attempted: 1,
    planned: 1,
    steps: [
      {
        id: 'step',
        seq: 1,
        memberId: 'a',
        model: 'model',
        stage: 'draft',
        keyId: 'default',
        host: 'old.example.test',
        status: 'completed',
        sent: true,
        billed: 'unknown',
        finishReason: 'stop',
        streamed: true
      }
    ]
  }
  await Promise.all([settings.recordCapabilities(run), settings.saveConfig(config)])
  setMainHttpClient({
    proxySession: () => null,
    fetch: async () => new Response(null, { status: 503 })
  })
  const reopened = await reopen()
  expect(reopened.profile().config?.members).toEqual(config.members)
  expect(await reopened.models('default', true)).toEqual([
    {
      id: 'model',
      seenAt: list[0].seenAt,
      capabilities: { usage: false, finishReason: 'stop', stream: true }
    }
  ])
  expect((await reopened.models('second')).map((item) => item.id)).toEqual(['other'])
  await reopened.connect({ baseUrl, apiKey: 'replacement' }, true)
  await expect(reopened.models()).rejects.toThrow('503')
})

it('does not release stale models when a pending refresh fails after a key is replaced', async () => {
  const settings = await reopen()
  await settings.connect({ baseUrl, apiKey: 'first-secret' }, false)
  setMainHttpClient({
    proxySession: () => null,
    fetch: async () => Response.json({ data: [{ id: 'private-deployment' }] })
  })
  await settings.models()
  const dispatched = Promise.withResolvers<void>()
  const response = Promise.withResolvers<Response>()
  setMainHttpClient({
    proxySession: () => null,
    fetch: () => {
      dispatched.resolve()
      return response.promise
    }
  })
  const pending = settings.models('default', true)
  await dispatched.promise
  await settings.connect({ baseUrl, apiKey: 'replacement' }, false)
  response.resolve(new Response(null, { status: 503 }))
  await expect(pending).rejects.toThrow('连接已变更')
  expect(settings.profile().keys[0].models).toBeUndefined()
})
