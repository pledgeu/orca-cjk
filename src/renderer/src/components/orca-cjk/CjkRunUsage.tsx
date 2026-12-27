// @protected-copy scope=file
import type { CjkRun, CjkStep } from '#shared/orca-cjk'
import { useTranslate } from '@/i18n/use-translate'
import { costText } from './CjkPrices'

function totalTokens({ usage }: CjkStep): number | undefined {
  if (usage?.total !== undefined) {
    return usage.total
  }
  if (usage?.input !== undefined && usage.output !== undefined) {
    return usage.input + usage.output
  }
  return undefined
}

export function RunUsage({ run }: { run: CjkRun }): React.JSX.Element {
  const t = useTranslate()
  const sent = run.steps.filter((s) => s.sent && !s.reused)
  const known = sent.filter(
    (s) =>
      s.usage !== undefined &&
      [s.usage.total, s.usage.input, s.usage.output].some((n) => n !== undefined)
  )

  const total =
    sent.length && sent.every((step) => totalTokens(step) !== undefined)
      ? sent.reduce((n, step) => n + (totalTokens(step) ?? 0), 0)
      : undefined
  return (
    <div
      className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground"
      role="status"
    >
      <span>
        {t('orcaCjk.coverage', 'Usage reported for {{known}}/{{sent}} requests', {
          known: known.length,
          sent: sent.length
        })}
      </span>
      <span>
        ·{' '}
        {total === undefined
          ? t('orcaCjk.totalUnknown', 'Total tokens unknown')
          : t('orcaCjk.totalTokens', '{{total}} tokens', { total })}
      </span>
      <span>· {costText(t, run)}</span>
      <span>
        · {t('orcaCjk.costNote', 'Limits apply to request counts. Check your gateway for charges.')}
      </span>
    </div>
  )
}
