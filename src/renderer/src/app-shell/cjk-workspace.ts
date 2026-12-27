import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-identity'
import type { WorktreeActivationOptions } from '@/lib/workspace/activation/worktree-activation-surface-selection'
import type { AppState } from '@/store/types'
import { isPairedWebClientWindow } from './chrome/desktop-window-chrome'

export const isCjkDesktop =
  import.meta.env?.DEV && import.meta.env.RENDERER_VITE_CJK_DESKTOP === '1'

export function canUseCjkChat(): boolean {
  return (
    isCjkDesktop &&
    typeof window !== 'undefined' &&
    !!window.api?.orcaCjk &&
    isMainWindow() &&
    !isPairedWebClientWindow()
  )
}

export const CJK_WORKSPACE_FIELDS = [
  'activeWorktreeId',
  'activeWorkspaceExecutionHostId',
  'cjkWorkbench'
] as const

export function selectCjkChat(
  state: Pick<AppState, (typeof CJK_WORKSPACE_FIELDS)[number]>
): boolean {
  return (
    canUseCjkChat() &&
    state.activeWorktreeId !== null &&
    (state.cjkWorkbench?.id !== state.activeWorktreeId ||
      state.cjkWorkbench.hostId !== state.activeWorkspaceExecutionHostId)
  )
}

export function opensCjkChat(options?: WorktreeActivationOptions): boolean {
  return (
    canUseCjkChat() &&
    !options?.providesInitialSurface &&
    options?.agent === undefined &&
    !options?.startup &&
    !options?.backendStartupTerminalSpawned &&
    !options?.issueCommand &&
    !options?.defaultTabs?.tabs.length &&
    !options?.createNewTerminalForStartup &&
    (!options?.initialCwd || options.navigationIntent === 'user-open')
  )
}
