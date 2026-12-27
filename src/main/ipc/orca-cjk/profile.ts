import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { isFileMissing } from '#shared/errors/errno-code'
import type { CjkConfig, CjkConnection, CjkProfile } from '#shared/orca-cjk'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { getSecretStore } from '#shared/secure-storage/secret-store'
import { writeFileDurable, durableWriteTempPath } from '../../filesystem/durable-file-write'
import { validateConnection } from '../../runtime/harness/gateway'

const id = lazyZodSchema(() => z.string().trim().min(1).max(128))
const name = lazyZodSchema(() => z.string().trim().min(1).max(60))
const member = lazyZodSchema(() =>
  z.object({
    id,
    keyId: id.optional(),
    role: z.string().max(2000),
    model: z.string().trim().max(256),
    skillIds: z.array(id).max(50)
  })
)
const skill = lazyZodSchema(() =>
  z.object({
    id,
    name: z.string().trim().min(1).max(100),
    content: z.string().min(1).max(32_000)
  })
)
const config = lazyZodSchema(() =>
  z.object({
    mode: z.enum(['single', 'team', 'heming']),
    members: z.array(member).min(1).max(12),
    editor: member,
    skills: z.array(skill).max(50),
    concurrency: z.number().int().min(1).max(12),
    maxCalls: z.number().int().min(1).max(25)
  })
)
const connection = lazyZodSchema(() =>
  z.object({
    baseUrl: z.string().trim().min(1).max(2048),
    apiKey: z.string().trim().min(1).max(8192)
  })
)
const persisted = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    baseUrl: z.string().max(2048),
    config: config.optional(),
    keys: z.array(z.object({ id, name, sealed: z.string().min(1) })).max(12)
  })
)

type KeyEntry = { id: string; name: string; sealed?: string; apiKey?: string }
type Settings = { baseUrl: string; config?: CjkConfig; keys: KeyEntry[] }

export function parseConfig(input: unknown): CjkConfig {
  const result = config.safeParse(input)
  if (!result.success) {
    throw new Error('请检查成员、模型、Skill 内容与调用上限。')
  }
  return result.data
}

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

async function unseal(entry: KeyEntry, baseUrl: string): Promise<string> {
  if (entry.apiKey) {
    return entry.apiKey
  }
  try {
    const store = getSecretStore()
    const cipher = Buffer.from(entry.sealed!, 'base64')
    const text = store.asyncProtection
      ? await store.asyncProtection.unsealAsync(cipher)
      : store.decryptString(cipher)
    const saved = connection.extend({ id }).parse(JSON.parse(text))
    // Bind the secret to the original endpoint even if the public profile file changes.
    if (saved.baseUrl === baseUrl && saved.id === entry.id) {
      return saved.apiKey
    }
  } catch {
    // A locked keychain must never trigger account fallback.
  }
  throw new Error('无法解锁该 Key。请检查系统钥匙串或重新连接。')
}

export class CjkSettings {
  private readonly file: string
  private state: Settings = { baseUrl: '', keys: [] }

  constructor(profileDirectory: string) {
    this.file = join(profileDirectory, 'orca-cjk.json')
  }

  async load(): Promise<void> {
    try {
      this.state = persisted.parse(JSON.parse(await readFile(this.file, 'utf8')))
    } catch (error) {
      if (!isFileMissing(error)) {
        throw new Error('无法读取个人模型配置，请检查当前配置目录中的 orca-cjk.json。')
      }
    }
  }

  profile(): CjkProfile {
    const keys = this.state.keys.map((entry) => ({
      id: entry.id,
      name: entry.name,
      keyStorage: entry.sealed ? ('encrypted' as const) : ('session' as const)
    }))
    return {
      baseUrl: this.state.baseUrl,
      keys,
      keyStorage: keys.find((key) => key.id === 'default')?.keyStorage ?? 'none',
      config: this.state.config
    }
  }

  private async commit(next: Settings): Promise<void> {
    const keys = next.keys.flatMap(({ id, name, sealed }) => (sealed ? [{ id, name, sealed }] : []))
    const data = JSON.stringify({ version: 1, baseUrl: next.baseUrl, config: next.config, keys })
    try {
      await writeFileDurable(durableWriteTempPath(this.file), this.file, data, 0o600)
    } catch {
      throw new Error('无法保存个人模型配置，请检查磁盘空间和目录权限。')
    }
    this.state = next
  }

  async connect(input: unknown, remember: unknown, keyId = 'default', label = '默认 Key') {
    const parsed = z.object({ connection, id, name }).safeParse({
      connection: input,
      id: keyId,
      name: label
    })
    if (!parsed.success || typeof remember !== 'boolean') {
      throw new Error('请检查网关地址、Key 名称及凭据。')
    }
    const { baseUrl, apiKey } = validateConnection(parsed.data.connection)
    if (this.state.keys.length && baseUrl !== this.state.baseUrl) {
      throw new Error('请先移除现有 Key，再更换网关地址。')
    }
    const keys = this.state.keys.filter((key) => key.id !== parsed.data.id)
    if (keys.length >= 12 || keys.some((key) => key.name === parsed.data.name)) {
      throw new Error('Key 名称需唯一，最多可以配置 12 把。')
    }
    const entry: KeyEntry = { id: parsed.data.id, name: parsed.data.name }
    if (remember) {
      const payload = JSON.stringify({ baseUrl, apiKey, id: entry.id })
      entry.sealed = await seal(payload).catch(() => undefined)
    }
    if (!entry.sealed) {
      entry.apiKey = apiKey
    }
    await this.commit({ ...this.state, baseUrl, keys: [...keys, entry] })
    return this.profile()
  }

  async disconnect(keyId?: string) {
    const keys = keyId === undefined ? [] : this.state.keys.filter((key) => key.id !== keyId)
    await this.commit({ ...this.state, keys })
    return this.profile()
  }

  async connection(keyId = 'default'): Promise<CjkConnection> {
    const entry = this.state.keys.find((key) => key.id === keyId)
    if (!entry) {
      throw new Error('所选 Key 未连接，请为成员和定稿人选择可用的 Key。')
    }
    const baseUrl = this.state.baseUrl
    return { baseUrl, apiKey: await unseal(entry, baseUrl) }
  }

  saveConfig(config: CjkConfig): Promise<void> {
    return this.commit({ ...this.state, config })
  }
}
