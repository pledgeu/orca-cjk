import { randomUUID } from 'node:crypto'
import { dialog } from 'electron'
import { openDocuments, type WorkspaceDocuments } from '../../runtime/harness/workspace/documents'
import { openTaskDocuments } from '../../runtime/harness/workspace/task-files'
import { senderIs } from '../../window/app-window-registry'
import type { OrcaCjkApi } from '#shared/orca-cjk'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import type { Store } from '../../persistence/loading-store/store'
import { PriceBook, validatePrices } from '../../runtime/harness/budget/price-book'
import { exportCjkRun } from '../../runtime/harness/ledger/export'
import { RunLedger } from '../../runtime/harness/ledger/run-ledger'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { isFullTrustUIRendererMainFrame } from '../ui'
import { latestEval, library, saveExport } from './files'
import { CjkSettings } from './profile'
import { CjkRuns } from './runs'
import { taskDirectory } from './task-directory'

export function registerCjkHandlers(ipc: IpcHandleRegistrar, store: Store): void {
  const operations = new Map<string, Promise<void>>()
  const directory = store.getProfileStorageDirectory()
  const profile = new CjkSettings(directory)
  const ledger = new RunLedger(directory)
  const prices = new PriceBook(directory)
  const runs = new CjkRuns(profile, ledger, prices, () => library(store).listSkills())
  let ready: Promise<void> | undefined

  async function load() {
    try {
      await profile.load()
      await runs.load()
    } catch (error) {
      ready = undefined
      throw error
    }
  }
  function handle<K extends Exclude<keyof OrcaCjkApi, 'onProgress'>>(
    method: K,
    action: (...args: Parameters<OrcaCjkApi[K]>) => unknown,
    lane = 'profile'
  ): void {
    ipc.handle(`orcaCjk:${method}`, (event, ...args: Parameters<OrcaCjkApi[K]>) => {
      const first = args[0]
      const repository =
        method === 'start' &&
        typeof first === 'object' &&
        first !== null &&
        'repository' in first &&
        first.repository === true
      if (
        !isFullTrustUIRendererMainFrame(event) ||
        ((method === 'readTaskDocuments' || repository) && !senderIs(event.sender, 'main'))
      ) {
        throw new Error('仅允许本机工作台使用个人模型。')
      }
      return runKeyedSerializedOperation(operations, lane, async () => {
        ready ??= load()
        await ready
        return action(...args)
      })
    })
  }
  handle('profile', () => profile.profile())
  handle('connect', async (connection, remember, keyId = 'default', name) => {
    runs.ensureIdle()
    const previous = profile.profile().keys.find((k) => k.id === keyId)
    const result = await profile.connect(connection, remember, keyId, name)
    if (previous?.baseUrl !== result.keys.find((k) => k.id === keyId)?.baseUrl) {
      await prices.update(keyId)
    }
    return result
  })
  handle('disconnect', async (keyId) => {
    runs.ensureIdle()
    const removed = profile.profile().keys.filter((k) => keyId === undefined || keyId === k.id)
    const result = await profile.disconnect(keyId)
    for (const key of removed) {
      await prices.update(key.id)
    }
    return result
  })
  handle('models', (keyId, refresh) => profile.models(keyId, refresh), 'models')
  handle('saveConfig', (config) => profile.saveConfig(config))
  type Task = { workspaceId: string; folder: string }
  let selection: { id: string; documents: WorkspaceDocuments; task?: Task } | undefined
  function select(documents: WorkspaceDocuments, task?: Task) {
    const id = randomUUID()
    selection = { id, documents, task }
    return { id, names: documents.names }
  }
  handle('chooseDocuments', async () => {
    runs.ensureIdle()
    const { canceled, filePaths } = await dialog.showOpenDialog({
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Documents', extensions: ['md', 'txt', 'csv', 'json'] }]
    })
    if (canceled || !filePaths.length) {
      return null
    }
    return select(await openDocuments(filePaths))
  })
  handle('readTaskDocuments', async (workspaceId) => {
    runs.ensureIdle()
    const folder = await taskDirectory(store, workspaceId)
    const documents = await openTaskDocuments(folder)
    return select(documents, { workspaceId, folder })
  })
  handle('clearDocuments', (id) => {
    if (selection?.id === id) {
      selection = undefined
    }
  })
  handle('start', async (input) => {
    if (input.repository === true) {
      runs.ensureIdle()
      if (
        process.platform !== 'darwin' ||
        !input.workspaceId ||
        input.documentsId !== undefined ||
        input.parentId !== undefined ||
        input.mode !== 'single'
      ) {
        throw new Error('请在本机 macOS 项目中新建单模型代码任务。')
      }
      return runs.start(input, undefined, undefined, await taskDirectory(store, input.workspaceId))
    }
    if (input.documentsId === undefined) {
      return runs.start(input)
    }
    if (!selection || input.documentsId !== selection.id) {
      throw new Error('请重新选择本次任务的文档。')
    }
    const { documents, task } = selection
    selection = undefined
    if (
      task &&
      (task.workspaceId !== input.workspaceId ||
        input.parentId !== undefined ||
        (await taskDirectory(store, task.workspaceId)) !== task.folder)
    ) {
      throw new Error('工作区或对话已变更，请重新读取 TASK.md。')
    }
    return runs.start(input, undefined, documents)
  })
  handle('current', () => runs.current())
  handle('cancel', (id, memberId) => runs.cancel(id, memberId), 'cancel')
  handle('history', (query) => ledger.history(query))
  handle('getRun', (id) => ledger.getRun(id))
  handle('deleteRun', (id) => runs.delete(id))
  handle('pinRun', (id, pinned) => ledger.pin(id, pinned === true))
  handle('retryStep', (id, seq, repair) => runs.retry(id, seq, repair))
  handle('exportRun', async (id, format) => {
    const run = await ledger.getRun(id)
    if (!run) {
      throw new Error('未找到运行记录。')
    }
    return exportCjkRun(run, format)
  })
  handle('saveExport', saveExport, 'saveDialog')
  handle('prices', () => prices.list())
  handle('savePrice', (input) => {
    const [entry] = validatePrices([input])
    if (!profile.profile().keys.some((k) => k.id === entry.keyId)) {
      throw new Error('所选 Key 尚未绑定。')
    }
    return prices.update(entry.keyId, entry.model, entry)
  })
  handle('deletePrice', (id, model) => {
    if (!model || typeof model !== 'string') {
      throw new Error('请选择模型。')
    }
    return prices.update(id, model)
  })
  handle('listSkills', () => library(store).listSkills(profile.profile().config?.skills))
  handle('importSkill', (...args) => library(store).importSkill(...args))
  handle('deleteSkill', (...args) => library(store).deleteSkill(...args))
  handle('renameSkill', (...args) => library(store).renameSkill(...args))
  handle('latestEval', latestEval)
}
