import { CjkChat } from '@/components/orca-cjk/CjkChat'
import { workspaceIdentityForRenderer } from '@/lib/workspace/ownership/window-ownership-snapshot-queries'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { showClientCreationActionError } from '@/lib/workspace/creation/surface-policy/client-creation-action-error'
import { ensureWebRuntimeWorktreeTerminalAfterWake } from '@/runtime/hosted-terminals/restoration/web-runtime-worktree-terminal-after-wake'
import { appStoreActions } from '@/store/actions'
import {
  useActiveWorktree,
  useActiveWorktreeId
} from '@/store/workspaces/selection/use-selected-worktree'

export default function CjkWorkspacePage({
  visible
}: {
  visible: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const workspaceId = useActiveWorktreeId()
  const workspace = useActiveWorktree()
  const hostId = useAppStoreKey('activeWorkspaceExecutionHostId')
  if (!workspaceId) {
    return null
  }
  const openWorkbench = (): void => {
    appStoreActions.setCjkWorkbenchVisible(true)
    if (appStoreActions.reconcileWorktreeTabModel(workspaceId).renderableTabCount === 0) {
      const groupId = appStoreActions.ensureWorktreeRootGroup(workspaceId)
      void appStoreActions
        .openNewTerminalTabInActiveWorkspace(groupId)
        .catch(showClientCreationActionError)
    } else {
      ensureWebRuntimeWorktreeTerminalAfterWake(workspaceId)
    }
  }
  return (
    <div
      className={visible ? 'flex min-h-0 min-w-0 flex-1 flex-col' : 'hidden'}
      inert={!visible}
      aria-hidden={!visible}
      data-cjk-workspace=""
    >
      <CjkChat
        workspaceId={workspaceIdentityForRenderer(workspaceId, hostId ?? workspace?.hostId)}
        workspaceName={workspace?.displayName || t('sidebar.cardDisplay.workspace', 'Workspace')}
        onTerminal={openWorkbench}
      />
    </div>
  )
}
