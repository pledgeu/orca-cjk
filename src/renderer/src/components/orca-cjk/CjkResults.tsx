import { Copy, ChevronRight, Square } from 'lucide-react'
import type { CjkConfig, CjkProfile, CjkRun, CjkStep } from '#shared/orca-cjk'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate, type Translate } from '@/i18n/use-translate'

function usageText(step: CjkStep, t: Translate): string {
  const { usage } = step
  if (step.status === 'queued' || step.status === 'running') {
    return ''
  }
  if (!usage) {
    return t('orcaCjk.usageUnknown', 'Usage unknown')
  }
  if (usage.input === undefined && usage.output === undefined) {
    return usage.total === undefined
      ? t('orcaCjk.usageUnknown', 'Usage unknown')
      : t('orcaCjk.totalTokens', '{{total}} tokens', { total: usage.total })
  }
  return t('orcaCjk.usage', 'Input {{input}} · Output {{output}} tokens', {
    input: usage.input ?? t('orcaCjk.unknown', 'Unknown'),
    output: usage.output ?? t('orcaCjk.unknown', 'Unknown')
  })
}

export function Results({
  run,
  snapshot,
  onStop
}: {
  run: CjkRun
  snapshot?: { config: CjkConfig; keys: CjkProfile['keys']; prompt: string }
  onStop: (memberId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { copyText, status } = useClipboardTextCopyFeedback(run.answer ?? '')
  const statuses = {
    queued: t('orcaCjk.queued', 'Queued'),
    running: t('orcaCjk.running', 'Running'),
    completed: t('orcaCjk.completed', 'Completed'),
    failed: t('orcaCjk.failed', 'Failed'),
    cancelled: t('orcaCjk.cancelled', 'Canceled')
  }
  const stages = {
    draft: t('orcaCjk.draft', 'Draft'),
    review: t('orcaCjk.review', 'Review'),
    final: t('orcaCjk.final', 'Final')
  }
  const drafts = run.steps.filter((step) => step.stage === 'draft')
  function name(id: string): string {
    const index = drafts.findIndex((step) => step.memberId === id)
    return index === -1
      ? t('orcaCjk.finalEditor', 'Editor')
      : t('orcaCjk.member', 'Member {{index}}', { index: index + 1 })
  }
  return (
    <div className="space-y-5">
      {snapshot?.prompt && (
        <p className="scrollbar-sleek max-h-28 overflow-y-auto whitespace-pre-wrap wrap-anywhere rounded-lg bg-muted/60 px-4 py-3 text-sm">
          {snapshot.prompt}
        </p>
      )}
      {run.answer && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">{t('orcaCjk.answer', 'Final answer')}</h3>
            <Button size="toolbar" variant="ghost" onClick={() => void copyText()}>
              <Copy />
              {status === 'copied'
                ? t('orcaCjk.copied', 'Copied')
                : status === 'failed'
                  ? t('orcaCjk.copyFailed', 'Copy failed')
                  : t('orcaCjk.copy', 'Copy answer')}
            </Button>
          </div>
          <div
            className="select-text whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed"
            data-testid="orca-cjk-answer"
          >
            {run.answer}
          </div>
        </div>
      )}
      {run.error && (
        <p role="alert" className="text-sm text-destructive">
          {run.error}
        </p>
      )}
      <div className="space-y-2">
        <h3 className="text-sm font-medium">{t('orcaCjk.steps', 'Run details')}</h3>
        <div className="divide-y rounded-lg border">
          {run.steps.map((step) => {
            const person =
              step.stage === 'final'
                ? snapshot?.config.editor
                : snapshot?.config.members.find((m) => m.id === step.memberId)
            const key = person && snapshot?.keys.find((k) => k.id === (person.keyId ?? 'default'))
            const assigned = person?.skillIds
              .map((id) => snapshot?.config.skills.find((s) => s.id === id)?.name)
              .filter(Boolean)
            const stoppable = step.status === 'running' || step.status === 'queued'
            return (
              <div key={step.stage + step.memberId} className="flex items-start gap-1 px-3 py-2">
                <details className="group min-w-0 flex-1" open={step.status === 'failed'}>
                  <summary className="flex min-h-7 cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                    <ChevronRight className="size-3.5 text-muted-foreground group-open:rotate-90" />
                    <span className="font-medium">
                      {stages[step.stage]}
                      {step.stage !== 'final' && ` · ${name(step.memberId)}`}
                    </span>
                    <span className="mr-auto wrap-anywhere font-mono">{step.model}</span>
                    <span className="text-muted-foreground">{usageText(step, t)}</span>
                    {step.status === 'running' && <LoadingSpinner className="size-3.5" />}
                    <span className={step.status === 'failed' ? 'text-destructive' : ''}>
                      {statuses[step.status]}
                    </span>
                  </summary>
                  <div className="space-y-2 py-2 pl-5 select-text wrap-anywhere text-xs leading-relaxed">
                    {person && (
                      <p>
                        {[person.role, key?.name, ...(assigned ?? [])].filter(Boolean).join(' · ')}
                      </p>
                    )}
                    <p className="text-muted-foreground">
                      {t('orcaCjk.reportedId', 'Model ID from gateway · {{id}}', {
                        id: step.returnedModel ?? t('orcaCjk.unknown', 'Unknown')
                      })}
                      {step.requestId && ` · ${step.requestId}`}
                    </p>
                    {step.error && <p className="text-destructive">{step.error}</p>}
                    {step.reviews
                      ? step.reviews.map((r) => (
                          <p key={r.memberId} className="whitespace-pre-wrap">
                            <strong>
                              {t('orcaCjk.reviewFor', 'Review of {{person}}', {
                                person: name(r.memberId)
                              })}{' '}
                              ·{' '}
                            </strong>
                            {r.text}
                          </p>
                        ))
                      : step.text &&
                        step.stage !== 'final' && (
                          <p className="whitespace-pre-wrap">{step.text}</p>
                        )}
                  </div>
                </details>
                {stoppable && (
                  <Button
                    variant="ghost"
                    size="toolbar"
                    onClick={() => onStop(step.memberId)}
                    aria-label={t('orcaCjk.stopMember', 'Stop {{person}}', {
                      person: name(step.memberId)
                    })}
                  >
                    <Square className="size-3" />
                    {t('orcaCjk.stop', 'Stop')}
                  </Button>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
