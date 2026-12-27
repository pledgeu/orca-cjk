import { useEffect, useState } from 'react'
import { MessageSquareText, Workflow } from 'lucide-react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { ModalBoundary } from '@/app-shell/root-surfaces/app-root-surface-boundaries'
import { useLatchedOpen } from '@/app-shell/root-surfaces/use-latched-open'
import { lazyWithLocalRetry } from '@/app-shell/startup/lazy-with-retry'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useElementSize } from '@/hooks/use-element-size'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'

const Workbench = lazyWithLocalRetry(() => import('./CjkWorkbench'))
const OPEN_CJK = 'orca:open-cjk'
export const CJK_CLOSED = 'orca:cjk-closed'

export function canOpenCjk(): boolean {
  return !isPairedWebClientWindow() && !isSecondaryAppWindow() && Boolean(window.api.orcaCjk)
}

export function openCjk(): void {
  window.dispatchEvent(new Event(OPEN_CJK))
}

export function CjkLauncher({
  onBackToChat
}: {
  onBackToChat?: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const { ref, size } = useElementSize<HTMLDivElement>()
  const compact = (size?.width ?? 0) < 78
  if (!canOpenCjk()) {
    return null
  }
  const label = onBackToChat
    ? t('orcaCjk.backToChat', 'Back to chat')
    : t('orcaCjk.title', 'Models & Skills')
  const Icon = onBackToChat ? MessageSquareText : Workflow
  const button = (
    <Button
      variant="ghost-muted"
      size={compact ? 'icon-xs' : 'xs-compact'}
      data-testid={onBackToChat ? 'orca-cjk-back-to-chat' : 'orca-cjk-open'}
      aria-label={label}
      onClick={onBackToChat ?? openCjk}
    >
      {compact ? <Icon className="size-3.5" /> : label}
    </Button>
  )
  return (
    <div ref={ref} className="flex w-6 grow items-center">
      <div className="titlebar-no-drag flex">
        {compact ? (
          <Tooltip>
            <TooltipTrigger asChild>{button}</TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={6}>
              {label}
            </TooltipContent>
          </Tooltip>
        ) : (
          button
        )}
      </div>
    </div>
  )
}

export function CjkWorkbenchHost(): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  const mounted = useLatchedOpen(open)
  useEffect(() => {
    const show = (): void => setOpen(true)
    window.addEventListener(OPEN_CJK, show)
    return () => window.removeEventListener(OPEN_CJK, show)
  }, [])
  if (!mounted || !window.api.orcaCjk || !canOpenCjk()) {
    return null
  }
  return (
    <ModalBoundary boundaryId="modal.orca-cjk" resetKey={open} reportAsCrash={false}>
      <Workbench
        fallback={null}
        api={window.api.orcaCjk}
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          if (!next) {
            window.dispatchEvent(new Event(CJK_CLOSED))
          }
        }}
      />
    </ModalBoundary>
  )
}
