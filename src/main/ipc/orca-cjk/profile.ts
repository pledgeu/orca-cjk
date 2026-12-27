import { randomUUID } from 'node:crypto'
import { lstat, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { z } from 'zod'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { hasErrorCode, isFileMissing } from '#shared/errors/errno-code'
import type { CjkConfig, CjkConnection, CjkProfile, CjkRun, ModelInfo } from '#shared/orca-cjk'
import { getSecretStore } from '#shared/secure-storage/secret-store'
import {
  durableWriteTempPath,
  syncDirectory,
  writeFileDurable
} from '../../filesystem/durable-file-write'
import { GatewayError, listModels, validateConnection } from '../../runtime/harness/gateway'
import { echoesCredential } from '../../runtime/harness/gateway-response'
import {
  isFresh,
  observeModels,
  refreshModels,
  type ModelCache
} from '../../runtime/harness/models/cache'
import { connectionInput, parseConfig, persisted, savedConnection } from './profile-schema'

export { parseConfig } from './profile-schema'

type KeyEntry = ModelCache & {
  id: string
  name: string
  baseUrl: string
  revision: string
  sealed?: string
  apiKey?: string
}
type Settings = { baseUrl: string; config?: CjkConfig; keys: KeyEntry[] }

async function seal(value: string): Promise<string | undefined> {
  const store = getSecretStore()
  if (store.mockKeychain?.()) {
    return
  }
  const protection = store.asyncProtection
  if (protection) {
    if (await protection.isProtectedAsync()) {
      return (await protection.sealAsync(value)).toString('base64')
    }
  } else if (store.describeSealing?.().kind === 'os-keychain') {
    return store.encryptString(value).toString('base64')
  }
  return undefined
}

async function unseal(entry: KeyEntry): Promise<string> {
  if (entry.apiKey) {
    return entry.apiKey
  }
  try {
    const store = getSecretStore()
    const cipher = Buffer.from(entry.sealed!, 'base64')
    const text = store.asyncProtection
      ? await store.asyncProtection.unsealAsync(cipher)
      : store.decryptString(cipher)
    const saved = savedConnection.parse(JSON.parse(text))
    // Legacy sealed credentials predate key revisions but still bind the endpoint and ID.
    if (
      saved.baseUrl === entry.baseUrl &&
      saved.id === entry.id &&
      (saved.revision === undefined || saved.revision === entry.revision)
    ) {
      return saved.apiKey
    }
  } catch {
    // A locked keychain must never trigger account fallback.
  }
  throw new Error('无法解锁该 Key。请检查系统钥匙串或重新连接。')
}

async function backupLegacy(file: string, original: Buffer): Promise<void> {
  const backup = `${file}.v1.bak`
  try {
    await writeFile(backup, original, { flag: 'wx', mode: 0o600, flush: true })
    await syncDirectory(dirname(file))
  } catch (error) {
    // A crash between backup and migration may leave a complete copy.
    if (hasErrorCode(error, 'EEXIST') && (await lstat(backup).catch(() => null))?.isFile()) {
      const previous = await readFile(backup).catch(() => null)
      if (previous?.equals(original)) {
        return
      }
    }
    throw new Error('无法备份旧版配置，请检查 orca-cjk.json.v1.bak。')
  }
}

export class CjkSettings {
  private readonly file: string
  private readonly writes = new Map<string, Promise<void>>()
  private state: Settings = { baseUrl: '', keys: [] }

  constructor(profileDirectory: string) {
    this.file = join(profileDirectory, 'orca-cjk.json')
  }

  async load(): Promise<void> {
    let original: Buffer
    let saved: z.infer<typeof persisted>
    try {
      original = await readFile(this.file)
      saved = persisted.parse(JSON.parse(original.toString('utf8')))
    } catch (error) {
      if (isFileMissing(error)) {
        return
      }
      throw new Error('无法读取个人模型配置，请检查当前配置目录中的 orca-cjk.json。')
    }
    if (
      new Set(saved.keys.map((key) => key.id)).size !== saved.keys.length ||
      (saved.keys.length > 0 && !saved.baseUrl && saved.version === 1)
    ) {
      throw new Error('无法读取个人模型配置，请检查当前配置目录中的 orca-cjk.json。')
    }
    if (saved.version === 1) {
      await backupLegacy(this.file, original)
      const keys = saved.keys.map((key) => ({
        ...key,
        baseUrl: saved.baseUrl,
        revision: randomUUID()
      }))
      await this.update(() => ({ baseUrl: saved.baseUrl, config: saved.config, keys }))
    } else {
      this.state = saved
    }
  }

  profile(): CjkProfile {
    const keys = this.state.keys.map((entry) => ({
      id: entry.id,
      name: entry.name,
      baseUrl: entry.baseUrl,
      revision: entry.revision,
      models: entry.models,
      keyStorage: entry.sealed ? ('encrypted' as const) : ('session' as const)
    }))
    return {
      baseUrl: this.state.baseUrl,
      keys,
      keyStorage: keys.find((key) => key.id === 'default')?.keyStorage ?? 'none',
      config: this.state.config
    }
  }

  private update(change: (current: Settings) => Settings): Promise<void> {
    return runKeyedSerializedOperation(this.writes, 'settings', async () => {
      const next = change(this.state)
      if (next === this.state) {
        return
      }
      const keys = next.keys.flatMap(({ id, name, baseUrl, revision, sealed, models, fetchedAt }) =>
        sealed ? [{ id, name, baseUrl, revision, sealed, models, fetchedAt }] : []
      )
      const data = JSON.stringify({ version: 2, baseUrl: next.baseUrl, config: next.config, keys })
      if (
        next.keys.some(
          ({ apiKey }) => apiKey && echoesCredential(data, JSON.stringify(apiKey).slice(1, -1))
        )
      ) {
        throw new Error('请从配置中移除 API Key。')
      }
      try {
        await writeFileDurable(durableWriteTempPath(this.file), this.file, data, 0o600)
      } catch {
        throw new Error('无法保存个人模型配置，请检查磁盘空间和目录权限。')
      }
      this.state = next
    })
  }

  async connect(input: unknown, remember: unknown, keyId = 'default', label = '默认 Key') {
    const parsed = connectionInput.safeParse({
      connection: input,
      id: keyId,
      name: label
    })
    if (!parsed.success || typeof remember !== 'boolean') {
      throw new Error('请检查网关地址、Key 名称及凭据。')
    }
    const { baseUrl, apiKey } = validateConnection(parsed.data.connection)
    const entry: KeyEntry = {
      id: parsed.data.id,
      name: parsed.data.name,
      baseUrl,
      revision: randomUUID()
    }
    if (
      baseUrl.length > 2048 ||
      [entry.id, entry.name].some((text) => echoesCredential(text, apiKey))
    ) {
      throw new Error('请检查网关地址、Key 名称及凭据。')
    }
    if (remember) {
      const payload = JSON.stringify({ baseUrl, apiKey, id: entry.id, revision: entry.revision })
      entry.sealed = await seal(payload).catch(() => undefined)
    }
    if (!entry.sealed) {
      entry.apiKey = apiKey
    }
    await this.update((state) => {
      const keys = state.keys.filter((key) => key.id !== entry.id)
      if (keys.length >= 12 || keys.some((key) => key.name === entry.name)) {
        throw new Error('Key 名称需唯一，最多可以配置 12 把。')
      }
      return { ...state, baseUrl, keys: [...keys, entry] }
    })
    return this.profile()
  }

  async disconnect(keyId?: string) {
    await this.update((state) => ({
      ...state,
      keys: keyId === undefined ? [] : state.keys.filter((key) => key.id !== keyId)
    }))
    return this.profile()
  }

  private key(keyId: string, revision?: string): KeyEntry {
    const entry = this.state.keys.find((key) => key.id === keyId)
    if (!entry) {
      throw new Error('所选 Key 未连接，请为成员和定稿人选择可用的 Key。')
    }
    if (revision && entry.revision !== revision) {
      throw new Error('连接已变更，请重试。')
    }
    return entry
  }

  async connection(keyId = 'default'): Promise<CjkConnection> {
    const entry = this.key(keyId)
    const apiKey = await unseal(entry)
    return { baseUrl: this.key(keyId, entry.revision).baseUrl, apiKey }
  }

  async models(keyId = 'default', refresh = false): Promise<ModelInfo[]> {
    const entry = this.key(keyId)
    if (!refresh && entry.models && isFresh(entry)) {
      return entry.models
    }
    const connection = await this.connection(keyId)
    let ids: string[]
    try {
      ids = await listModels(connection, this.state.config?.timeoutMs)
    } catch (error) {
      if (error instanceof GatewayError && error.status && error.status < 500) {
        throw error
      }
      const cached = this.key(keyId, entry.revision).models
      if (cached?.length) {
        return cached
      }
      throw error
    }
    await this.update((state) => {
      const current = this.key(keyId, entry.revision)
      const cache = refreshModels(current, ids)
      return {
        ...state,
        keys: state.keys.map((key) => (key === current ? { ...key, ...cache } : key))
      }
    })
    return this.key(keyId, entry.revision).models ?? []
  }

  recordCapabilities(run: CjkRun): Promise<void> {
    const steps = run.steps.filter(
      (step) =>
        step.sent && !step.reused && (step.status === 'completed' || step.status === 'needs_repair')
    )
    return this.update((state) => {
      if (!steps.length) {
        return state
      }
      const keys = state.keys.map((key) => {
        const observations = steps.filter((step) => step.keyId === key.id)
        return observations.length
          ? { ...key, models: observeModels(key, observations, run.snapshot?.stream) }
          : key
      })
      return { ...state, keys }
    })
  }

  saveConfig(config: CjkConfig): Promise<void> {
    const valid = parseConfig(config)
    return this.update((state) => ({ ...state, config: valid }))
  }
}
