import { useState } from 'react'
import { Copy, ChevronRight, Square } from 'lucide-react'
import type { CjkRun, CjkStep, PriceEntry } from '#shared/orca-cjk'
import { cjkCost } from '#shared/orca-cjk-cost'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { RunUsage } from './CjkRunUsage'
import { Choice, Confirm } from './CjkControls'
import { costText } from './CjkPrices'
import {
  interruptedText,
  runError,
  sensitivityLabels,
  stageLabels,
  stepError,
  stepLabels
} from './cjk-run-labels'

function usageText(step: CjkStep, t: Translate): string {
  const { usage } = step
  if (!usage) {
    return t('orcaCjk.usageUnknown', 'Usage unknown')
  }
  if (usage.input === undefined && usage.output === undefined) {
    return usage.total === undefined
      ? t('orcaCjk.usageUnknown', 'Usage unknown')
      : t('orcaCjk.totalTokens', '{{total}} tokens', { total: usage.total })
  }
  return (
    t('orcaCjk.usage', 'Input {{input}} · Output {{output}} tokens', {
      input: usage.input ?? t('orcaCjk.unknown', 'Unknown'),
      output: usage.output ?? t('orcaCjk.unknown', 'Unknown')
    }) +
    (usage.cached !== undefined
      ? ` · ${t('orcaCjk.cachedUsage', 'Cached {{tokens}}', { tokens: usage.cached })}`
      : '')
  )
}

function CopyText({ text, answer = false }: { text: string; answer?: boolean }): React.JSX.Element {
  const t = useTranslate()
  const { copyText, status } = useClipboardTextCopyFeedback(text)
  return (
    <Button size="toolbar" variant="ghost" onClick={() => void copyText()}>
      <Copy />
      {status === 'copied'
        ? t('orcaCjk.copied', 'Copied')
        : status === 'failed'
          ? t('orcaCjk.copyFailed', 'Copy failed')
          : answer
            ? t('orcaCjk.copy', 'Copy answer')
            : t('orcaCjk.copyStep', 'Copy reply')}
    </Button>
  )
}

function Compare({
  drafts,
  name
}: {
  drafts: CjkStep[]
  name: (id: string) => string
}): React.JSX.Element {
  const t = useTranslate()
  const [pair, setPair] = useState([drafts[0].id, drafts[1].id])
  const choices = Object.fromEntries(drafts.map((d) => [d.id, `${name(d.memberId)} · ${d.model}`]))
  return (
    <details className="group">
      <summary className="flex cursor-pointer list-none items-center gap-1 text-sm font-medium">
        <ChevronRight className="size-4 group-open:rotate-90" />
        {t('orcaCjk.compare', 'Compare drafts')}
      </summary>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        {pair.map((id, index) => {
          const step = drafts.find((d) => d.id === id)
          return (
            <div key={index} className="min-w-0 space-y-2 rounded-lg border p-3">
              <Choice
                label={
                  index === 0
                    ? t('orcaCjk.leftDraft', 'First draft')
                    : t('orcaCjk.rightDraft', 'Second draft')
                }
                value={id}
                choices={choices}
                onChange={(next) =>
                  setPair(
                    pair.map((other, i) => (i === index ? next : other === next ? id : other))
                  )
                }
              />
              <p className="scrollbar-sleek max-h-96 overflow-auto text-sm leading-relaxed select-text whitespace-pre-wrap wrap-anywhere">
                {step?.text}
              </p>
            </div>
          )
        })}
      </div>
    </details>
  )
}

function retryDescription(t: Translate, run: CjkRun, step: CjkStep, prices: PriceEntry[]): string {
  const rate = prices.find((price) => price.keyId === step.keyId && price.model === step.model)
  const usage = step.usage
  const estimate =
    rate && usage?.input !== undefined && usage.output !== undefined
      ? costText(t, {
          currency: rate.currency,
          costEstimate: cjkCost(rate, usage.input, usage.output, usage.cached)
        })
      : t('orcaCjk.unknownCost', 'Cost unknown')
  return [
    `${sensitivityLabels(t)[run.snapshot?.sensitivity ?? 'personal']} · ${step.host} · ${step.model}`,
    step.status === 'needs_repair'
      ? t(
          'orcaCjk.repairConfirm',
          'Send one new review request. If the reviews are ready, the editor may send one more request to finish the answer.'
        )
      : t('orcaCjk.retryConfirm', 'Send one new request for this step in a separate run.'),
    t('orcaCjk.retryEstimate', 'This step at previous usage · {{estimate}}', { estimate }),
    t(
      'orcaCjk.retryCaution',
      'The original request may already be billable. Changes to the key or skills can prevent a retry.'
    )
  ].join('\n\n')
}

export type RetryStep = (run: CjkRun, step: CjkStep) => Promise<void>

export function Results({
  run,
  prices,
  onStop,
  onRetry
}: {
  run: CjkRun
  prices: PriceEntry[]
  onStop?: (memberId: string) => void
  onRetry?: RetryStep
}): React.JSX.Element {
  const t = useTranslate()
  const [retry, setRetry] = useState<CjkStep>()
  const stages = stageLabels(t)
  const statuses = stepLabels(t)
  const billing = {
    known: t('orcaCjk.reported', 'Charge confirmed'),
    unknown: t('orcaCjk.chargeUnknown', 'Charges unknown'),
    none: t('orcaCjk.none', 'No charge')
  }
  const config = run.snapshot
  const drafts = run.steps.filter((s) => s.stage === 'draft' && s.text)
  function name(id: string): string {
    const index = (
      config?.members.map((m) => m.id) ??
      run.steps.filter((s) => s.stage === 'draft').map((s) => s.memberId)
    ).indexOf(id)
    return index === -1
      ? t('orcaCjk.finalEditor', 'Editor')
      : t('orcaCjk.member', 'Member {{index}}', { index: index + 1 })
  }
  return (
    <div className="space-y-5">
      {run.snapshot?.saveBodies === false && (
        <p className="text-xs text-muted-foreground" role="status">
          {t(
            'orcaCjk.metadataOnly',
            'Only metadata is available in local history and exports. Step retries require saved text.'
          )}
        </p>
      )}
      {run.prompt && (
        <p className="scrollbar-sleek max-h-28 overflow-y-auto select-text whitespace-pre-wrap wrap-anywhere rounded-lg bg-muted/60 px-4 py-3 text-sm">
          {run.prompt}
        </p>
      )}
      {run.status === 'interrupted' ? (
        <p role="alert" className="text-sm text-destructive">
          {interruptedText(t, run)}
        </p>
      ) : (
        run.error && (
          <p role="alert" className="text-sm text-destructive">
            {runError(t, run)}
          </p>
        )
      )}
      {run.answer && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">{t('orcaCjk.answer', 'Final answer')}</h3>
            <CopyText text={run.answer} answer />
          </div>
          <div
            className="select-text whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed"
            data-testid="orca-cjk-answer"
          >
            {run.answer}
          </div>
        </div>
      )}
      {drafts.length > 1 && <Compare drafts={drafts} name={name} />}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="mr-auto text-sm font-medium">{t('orcaCjk.steps', 'Run details')}</h3>
          <span role="status" className="text-xs text-muted-foreground">
            {t('orcaCjk.counts', 'Planned {{planned}} · Attempted {{attempted}} · Sent {{sent}}', {
              planned: run.planned,
              attempted: run.attempted,
              sent: run.calls
            })}
          </span>
        </div>
        <div className="divide-y rounded-lg border">
          {run.steps.map((step) => {
            const person =
              step.stage === 'final'
                ? config?.editor
                : config?.members.find((m) => m.id === step.memberId)
            const assigned = person?.skillIds
              .map((id) => config?.skills.find((s) => s.id === id))
              .map((skill) => [skill?.name, skill?.digest?.slice(0, 8)].filter(Boolean).join(' '))
            const pending = step.status === 'running' || step.status === 'queued'
            const repair = step.status === 'needs_repair'
            const retryable =
              repair ||
              (!step.reused &&
                ['failed', 'unknown', 'blocked', 'cancelled'].includes(step.status) &&
                step.errorCode !== 'content_filter' &&
                step.finishReason !== 'content_filter')
            const error = stepError(t, step)
            const show = !!error || repair || step.status === 'unknown' || (pending && !!step.text)
            return (
              <div key={step.id} className="flex items-start gap-1 px-3 py-2">
                <details className="group min-w-0 flex-1" open={show}>
                  <summary className="flex min-h-7 cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                    <ChevronRight className="size-3.5 text-muted-foreground group-open:rotate-90" />
                    <span className="font-medium">
                      {stages[step.stage]}
                      {step.stage !== 'final' && ` · ${name(step.memberId)}`}
                      {step.targetIds?.length ? ` → ${step.targetIds.map(name).join(', ')}` : ''}
                    </span>
                    <span className="mr-auto wrap-anywhere font-mono">{step.model}</span>
                    {step.repeated && <span>{t('orcaCjk.repeated', 'Repeated sampling')}</span>}
                    {step.reused && <span>{t('orcaCjk.reused', 'Reused')}</span>}
                    {step.errorCode !== 'interrupted' &&
                      step.startedAt !== undefined &&
                      step.finishedAt !== undefined && (
                        <span className="tabular-nums text-muted-foreground">
                          {t('orcaCjk.duration', '{{seconds}} s', {
                            seconds: ((step.finishedAt - step.startedAt) / 1000).toFixed(2)
                          })}
                        </span>
                      )}
                    {step.status === 'running' && <LoadingSpinner className="size-3.5" />}
                    <span className={error ? 'text-destructive' : ''}>{statuses[step.status]}</span>
                    {!pending && (
                      <span className="flex w-full flex-wrap gap-x-2 pl-5 text-muted-foreground">
                        {!step.reused &&
                          (step.sent ? t('orcaCjk.sent', 'Sent') : t('orcaCjk.unsent', 'Not sent'))}
                        {step.sent && (
                          <>
                            <span>{billing[step.billed]}</span>
                            <span>{usageText(step, t)}</span>
                            <span>{costText(t, step)}</span>
                          </>
                        )}
                      </span>
                    )}
                  </summary>
                  <div className="space-y-2 py-2 pl-5 select-text wrap-anywhere text-xs leading-relaxed">
                    <p>
                      {[person?.role, step.host, ...(assigned ?? [])].filter(Boolean).join(' · ')}
                    </p>
                    <p className="text-muted-foreground">
                      {t('orcaCjk.reportedId', 'Model ID from gateway · {{id}}', {
                        id: step.returnedModel ?? t('orcaCjk.unknown', 'Unknown')
                      })}
                      {step.requestId &&
                        ` · ${t('orcaCjk.requestId', 'Request ID {{id}}', { id: step.requestId })}`}
                      {step.finishReason &&
                        ` · ${t('orcaCjk.finish', 'Finish · {{reason}}', { reason: step.finishReason })}`}
                    </p>
                    {step.price && (
                      <p className="text-muted-foreground">
                        {step.price.currency} ·{' '}
                        {t(
                          'orcaCjk.rateSummary',
                          'Input {{input}} · Output {{output}} · Cached {{cached}}',
                          {
                            input: step.price.inputPerMillion,
                            output: step.price.outputPerMillion,
                            cached: step.price.cachedInputPerMillion ?? step.price.inputPerMillion
                          }
                        )}{' '}
                        {step.price.updatedAt &&
                          new Date(step.price.updatedAt).toLocaleDateString()}
                      </p>
                    )}
                    {error && (
                      <p className="text-destructive">
                        {error} {step.errorCode && `(${step.errorCode})`}
                      </p>
                    )}
                    {step.reviews?.map((r) => (
                      <p key={r.memberId} className="whitespace-pre-wrap">
                        <strong>
                          {t('orcaCjk.reviewFor', 'Review of {{person}}', {
                            person: name(r.memberId)
                          })}{' '}
                          ·{' '}
                        </strong>
                        {r.text}
                      </p>
                    ))}
                    {step.text &&
                      (step.reviews?.length ? (
                        <details>
                          <summary className="cursor-pointer">
                            {t('orcaCjk.raw', 'Original response')}
                          </summary>
                          <p className="whitespace-pre-wrap">{step.text}</p>
                        </details>
                      ) : (
                        <p className="whitespace-pre-wrap text-sm">{step.text}</p>
                      ))}
                    <div className="flex flex-wrap gap-1">
                      {step.text && <CopyText text={step.text} />}
                      {onRetry && run.retryable && retryable && (
                        <Button variant="outline" size="toolbar" onClick={() => setRetry(step)}>
                          {repair
                            ? t('orcaCjk.repair', 'Repair review (+1 request)')
                            : t('orcaCjk.retryStep', 'Retry this step only (+1 request)')}
                        </Button>
                      )}
                    </div>
                  </div>
                </details>
                {onStop && pending && (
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
        <RunUsage run={run} />
      </div>
      {retry && onRetry && (
        <Confirm
          title={
            retry.status === 'needs_repair'
              ? t('orcaCjk.repair', 'Repair review (+1 request)')
              : t('orcaCjk.retryStep', 'Retry this step only (+1 request)')
          }
          description={retryDescription(t, run, retry, prices)}
          label={t('orcaCjk.confirmRetry', 'Confirm and send')}
          onClose={() => setRetry(undefined)}
          onConfirm={() => onRetry(run, retry)}
        />
      )}
    </div>
  )
}
