import { ipcRenderer } from 'electron'
import type { OrcaCjkApi } from '#shared/orca-cjk'
import { subscribeToIpc } from './subscribe-to-ipc'

export const orcaCjkApi: OrcaCjkApi = {
  profile: () => ipcRenderer.invoke('orcaCjk:profile'),
  connect: (connection, remember, keyId, name) =>
    ipcRenderer.invoke('orcaCjk:connect', connection, remember, keyId, name),
  disconnect: (keyId) => ipcRenderer.invoke('orcaCjk:disconnect', keyId),
  models: (keyId) => ipcRenderer.invoke('orcaCjk:models', keyId),
  saveConfig: (config) => ipcRenderer.invoke('orcaCjk:saveConfig', config),
  start: (request) => ipcRenderer.invoke('orcaCjk:start', request),
  current: () => ipcRenderer.invoke('orcaCjk:current'),
  cancel: (id, memberId) => ipcRenderer.invoke('orcaCjk:cancel', id, memberId),
  onProgress: (callback) => subscribeToIpc('orcaCjk:progress', (_, run) => callback(run))
}
