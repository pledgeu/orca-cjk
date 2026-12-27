import { ipcRenderer } from 'electron'
import type { OrcaCjkApi } from '#shared/orca-cjk'
import { subscribeToIpc } from './subscribe-to-ipc'

export const orcaCjkApi: OrcaCjkApi = {
  profile: () => ipcRenderer.invoke('orcaCjk:profile'),
  connect: (connection, remember, keyId, name) =>
    ipcRenderer.invoke('orcaCjk:connect', connection, remember, keyId, name),
  disconnect: (keyId) => ipcRenderer.invoke('orcaCjk:disconnect', keyId),
  models: (keyId, refresh) => ipcRenderer.invoke('orcaCjk:models', keyId, refresh),
  saveConfig: (config) => ipcRenderer.invoke('orcaCjk:saveConfig', config),
  chooseDocuments: () => ipcRenderer.invoke('orcaCjk:chooseDocuments'),
  readTaskDocuments: (workspaceId) => ipcRenderer.invoke('orcaCjk:readTaskDocuments', workspaceId),
  clearDocuments: (id) => ipcRenderer.invoke('orcaCjk:clearDocuments', id),
  start: (request) => ipcRenderer.invoke('orcaCjk:start', request),
  current: () => ipcRenderer.invoke('orcaCjk:current'),
  cancel: (id, memberId) => ipcRenderer.invoke('orcaCjk:cancel', id, memberId),
  history: (...args) => ipcRenderer.invoke('orcaCjk:history', ...args),
  getRun: (...args) => ipcRenderer.invoke('orcaCjk:getRun', ...args),
  deleteRun: (...args) => ipcRenderer.invoke('orcaCjk:deleteRun', ...args),
  pinRun: (...args) => ipcRenderer.invoke('orcaCjk:pinRun', ...args),
  retryStep: (...args) => ipcRenderer.invoke('orcaCjk:retryStep', ...args),
  exportRun: (...args) => ipcRenderer.invoke('orcaCjk:exportRun', ...args),
  saveExport: (...args) => ipcRenderer.invoke('orcaCjk:saveExport', ...args),
  prices: (...args) => ipcRenderer.invoke('orcaCjk:prices', ...args),
  savePrice: (...args) => ipcRenderer.invoke('orcaCjk:savePrice', ...args),
  deletePrice: (...args) => ipcRenderer.invoke('orcaCjk:deletePrice', ...args),
  listSkills: (...args) => ipcRenderer.invoke('orcaCjk:listSkills', ...args),
  importSkill: (...args) => ipcRenderer.invoke('orcaCjk:importSkill', ...args),
  deleteSkill: (...args) => ipcRenderer.invoke('orcaCjk:deleteSkill', ...args),
  renameSkill: (...args) => ipcRenderer.invoke('orcaCjk:renameSkill', ...args),
  latestEval: (...args) => ipcRenderer.invoke('orcaCjk:latestEval', ...args),
  onProgress: (callback) => subscribeToIpc('orcaCjk:progress', (_, run) => callback(run))
}
