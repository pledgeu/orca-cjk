import { randomUUID } from 'node:crypto'
import type { CjkConnection, CjkRequest, CjkRun, OrcaCjkApi } from '#shared/orca-cjk'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { createCollaboration } from '../../runtime/harness/collaboration'
import { listModels } from '../../runtime/harness/gateway'
import { sendToAllFullWindows } from '../../window/app-window-routing'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { isFullTrustUIRendererMainFrame } from '../ui'
import { CjkSettings, parseConfig } from './profile'

export function registerCjkHandlers(ipc: IpcHandleRegistrar, profileDirectory: string): void {
  const operations = new Map<string, Promise<void>>()
  let settings: CjkSettings | undefined
  let latest: CjkRun | null = null
  let active: ReturnType<typeof createCollaboration> | undefined

  function publish(run: CjkRun): void {
    latest = run
    sendToAllFullWindows('orcaCjk:progress', run)
  }

  function ensureIdle(): void {
    if (active) {
      throw new Error('任务正在运行。请等待完成或先停止当前任务。')
    }
  }

  async function start(profile: CjkSettings, input: CjkRequest): Promise<CjkRun> {
    ensureIdle()
    const config = parseConfig(input)
    if (typeof input.prompt !== 'string' || !input.prompt.trim() || input.prompt.length > 64_000) {
      throw new Error('请填写任务，最多 64,000 字符。')
    }
    const participants =
      config.mode === 'single' ? config.members.slice(0, 1) : [...config.members, config.editor]
    const connections = new Map<string, CjkConnection>()
    for (const keyId of new Set(participants.map((member) => member.keyId ?? 'default'))) {
      connections.set(keyId, await profile.connection(keyId))
    }
    const id = randomUUID()
    const collaboration = createCollaboration(
      id,
      connections,
      { ...config, prompt: input.prompt },
      publish
    )
    await profile.saveConfig(config)
    active = collaboration
    void collaboration
      .run()
      .catch(() => {
        if (latest?.id === id) {
          publish({ ...latest, status: 'failed', error: '任务意外中断。已发出的请求可能计费。' })
        }
      })
      .finally(() => {
        active = undefined
      })
    return latest!
  }

  function handle<K extends Exclude<keyof OrcaCjkApi, 'onProgress'>>(
    method: K,
    action: (profile: CjkSettings, ...args: Parameters<OrcaCjkApi[K]>) => unknown
  ): void {
    ipc.handle(`orcaCjk:${method}`, (event, ...args: Parameters<OrcaCjkApi[K]>) => {
      if (!isFullTrustUIRendererMainFrame(event)) {
        throw new Error('仅允许本机工作台使用个人模型。')
      }
      return runKeyedSerializedOperation(operations, 'profile', async () => {
        if (!settings) {
          const profile = new CjkSettings(profileDirectory)
          await profile.load()
          settings = profile
        }
        return action(settings, ...args)
      })
    })
  }
  handle('profile', (profile) => profile.profile())
  handle('connect', (profile, connection, remember, keyId, name) => {
    ensureIdle()
    return profile.connect(connection, remember, keyId, name)
  })
  handle('disconnect', (profile, keyId) => {
    ensureIdle()
    return profile.disconnect(keyId)
  })
  handle('models', async (profile, keyId) => {
    ensureIdle()
    return listModels(await profile.connection(keyId))
  })
  handle('saveConfig', (profile, config) => profile.saveConfig(parseConfig(config)))
  handle('start', start)
  handle('current', () => latest)
  handle('cancel', (_, id, memberId) => {
    if (latest?.id === id) {
      active?.cancel(memberId)
    }
  })
}
