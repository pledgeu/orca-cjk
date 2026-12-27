import { useEffect, useState } from 'react'
import type { CjkEvalSummary, OrcaCjkApi } from '#shared/orca-cjk'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate, useIntlLocale } from '@/i18n/use-translate'
import { actionError } from './CjkControls'

const reportPath = '~/.orca-cjk/eval/latest.json'

export function Evaluation({ api }: { api: OrcaCjkApi }): React.JSX.Element {
  const intlLocale = useIntlLocale()
  const t = useTranslate()
  const [summary, setSummary] = useState<CjkEvalSummary | null>()
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    let disposed = false
    void api
      .latestEval()
      .then((value) => {
        if (!disposed) {
          setSummary(value)
        }
      })
      .catch((reason) => {
        if (!disposed) {
          setError(actionError(t, reason))
        }
      })
    return () => {
      disposed = true
    }
  }, [api, t, refresh])
  return (
    <div className="space-y-3 text-sm">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-medium">{t('orcaCjk.latestEval', 'Latest evaluation')}</h3>
        <Button
          variant="outline"
          size="toolbar"
          onClick={() => {
            setError('')
            setSummary(undefined)
            setRefresh((i) => i + 1)
          }}
        >
          {t('orcaCjk.refresh', 'Refresh')}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : summary === undefined ? (
        <LoadingSpinner />
      ) : summary === null ? (
        <p>{t('orcaCjk.noEval', 'No report yet. Run the evaluation script to create one.')}</p>
      ) : (
        <>
          <p>
            {new Date(summary.createdAt).toLocaleString(intlLocale)} ·{' '}
            {t('orcaCjk.questions', 'Questions · {{count}}', { count: summary.questions })}
          </p>
          {summary.incomplete && (
            <p role="alert" className="text-destructive">
              {t(
                'orcaCjk.evalStopped',
                'Scoring stopped early. Only partial results are available.'
              )}
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            {t(
              'orcaCjk.evalScope',
              'Pass rates use scored answers. Extra judge rotations are listed separately in the full report.'
            )}
          </p>
          <div className="scrollbar-sleek overflow-auto">
            <table className="w-full text-left text-xs tabular-nums">
              <thead>
                <tr>
                  <th>{t('orcaCjk.setup', 'Setup')}</th>
                  <th>{t('orcaCjk.evalScored', 'Scored')}</th>
                  <th>{t('orcaCjk.evalCalls', 'Requests')}</th>
                  <th>{t('orcaCjk.evalTokens', 'Tokens')}</th>
                  <th>{t('orcaCjk.passRate', 'Pass rate')}</th>
                  <th>{t('orcaCjk.p95', 'p95 duration')}</th>
                  <th>{t('orcaCjk.costPerSuccess', 'Cost per success')}</th>
                </tr>
              </thead>
              <tbody>
                {summary.results.map((r) => (
                  <tr key={r.name} className="border-t">
                    <td className="py-2 pr-2 wrap-anywhere">
                      {r.name}
                      {r.repeated && ` · ${t('orcaCjk.repeated', 'Repeated sampling')}`}
                    </td>
                    <td>
                      {r.scored}/{summary.questions}
                    </td>
                    <td>{r.calls}</td>
                    <td>{r.tokens ?? t('orcaCjk.unknown', 'Unknown')}</td>
                    <td>
                      {r.passRate === null
                        ? t('orcaCjk.unknown', 'Unknown')
                        : `${(r.passRate * 100).toFixed(1)}%`}
                    </td>
                    <td>
                      {t('orcaCjk.duration', '{{seconds}} s', {
                        seconds: (r.p95Ms / 1000).toFixed(2)
                      })}
                    </td>
                    <td>
                      {r.costPerSuccess === null
                        ? t('orcaCjk.unknownCost', 'Cost unknown')
                        : `${r.costPerSuccess.toPrecision(4)} ${r.currency ?? ''}`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <p className="text-xs text-muted-foreground">
        {t('orcaCjk.reportFile', 'Full report')} ·{' '}
        <span className="font-mono select-text wrap-anywhere">{reportPath}</span>
      </p>
    </div>
  )
}
