import { isAbsolute, resolve } from 'node:path'
import { isRepoOnCatalogHost, LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { isFolderRepo } from '#shared/repository/repo-kind'
import { workspaceIdentityOf } from '#shared/window-ownership/window-claim-types'
import {
  getActiveSidebarWorkspaceId,
  parseWorkspaceKey
} from '#shared/workspace/identity/workspace-scope'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import { comparableLocalPath } from '../../filesystem/comparable-local-path'
import type { Store } from '../../persistence/loading-store/store'
import { isLocalPathInCurrentWorktreeCatalog } from '../../workspaces/catalog/repo-worktrees'
import { resolveAuthorizedPath } from '../filesystem/access/filesystem-auth'
import { resolveRegisteredWorktreePath } from '../worktrees/removal/registered-worktree-roots-cache'

const DENIED = '只能读取当前已授权的本机工作区，请确认工作区后重试。'

function localPath(path: string): string {
  if (
    !isAbsolute(path) ||
    /^[\\/]{2}/.test(path) ||
    path.split(/[\\/]/).includes('..') ||
    (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(path))
  ) {
    throw new Error(DENIED)
  }
  return resolve(path)
}

export async function taskDirectory(store: Store, workspaceId: string): Promise<string> {
  const session = store.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID)
  const id = getActiveSidebarWorkspaceId(
    session.activeWorkspaceKey ?? null,
    session.activeWorktreeId
  )
  if (
    !id ||
    (session.activeWorkspaceExecutionHostId ?? LOCAL_EXECUTION_HOST_ID) !==
      LOCAL_EXECUTION_HOST_ID ||
    workspaceId !== workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, id)
  ) {
    throw new Error(DENIED)
  }
  const scope = parseWorkspaceKey(id)
  if (scope?.type === 'folder') {
    const folder = store.getFolderWorkspace(scope.folderWorkspaceId)
    const group = folder && store.getProjectGroup(folder.projectGroupId)
    if (!folder || !group || !isRepoOnCatalogHost(folder) || !isRepoOnCatalogHost(group)) {
      throw new Error(DENIED)
    }
    const path = localPath(folder.folderPath)
    await resolveAuthorizedPath(path, store)
    return path
  }

  const workspace = splitWorktreeIdForFilesystem(id)
  const repo = workspace && store.getRepo(workspace.repoId)
  const meta = store.getWorktreeMeta(id)
  if (
    !workspace ||
    !repo ||
    !isRepoOnCatalogHost(repo) ||
    (meta?.hostId ?? LOCAL_EXECUTION_HOST_ID) !== LOCAL_EXECUTION_HOST_ID
  ) {
    throw new Error(DENIED)
  }
  const root = localPath(repo.path)
  const path = localPath(workspace.worktreePath)
  const matches = (candidate: string) =>
    comparableLocalPath(candidate) === comparableLocalPath(path)
  if (matches(root)) {
    return root
  }
  if (isFolderRepo(repo) || (!meta && !isLocalPathInCurrentWorktreeCatalog(store, repo, matches))) {
    throw new Error(DENIED)
  }
  await resolveRegisteredWorktreePath(path, store)
  return path
}
