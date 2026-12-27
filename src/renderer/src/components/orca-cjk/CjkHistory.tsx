import { useEffect, useState } from 'react'
import { ArrowLeft, Download, Pin } from 'lucide-react'
import { toast } from 'sonner'
import type { CjkRun, CjkRunSummary, OrcaCjkApi, PriceEntry } from '#shared/orca-cjk'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { getIntlLocale } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { actionError, Choice, Confirm } from './CjkControls'
import { costText } from './CjkPrices'
import { Results, type RetryStep } from './CjkResults'
import { modeLabels, runLabels } from './cjk-run-labels'

export function RunExport({ api, id }: { api: OrcaCjkApi; id: string }): React.JSX.Element {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  const [format, setFormat] = useState<'markdown' | 'json' | 'csv'>('markdown')
  const [error, setError] = useState('')
  async function save(): Promise<void> {
    setBusy(true)
    setError('')
    try {
      const data = await api.exportRun(id, format)
      const name = `orca-cjk-${id}.${format === 'markdown' ? 'md' : format}`
      if (await api.saveExport(name, data)) {
        toast.success(t('orcaCjk.exported', 'Export saved'))
      }
    } catch (reason) {
      setError(actionError(t, reason))
    }
    setBusy(false)
  }
  return (
    <div className="flex flex-wrap items-center gap-1">
      <Choice
        label={t('orcaCjk.format', 'Export format')}
        value={format}
        choices={{ markdown: 'Markdown', json: 'JSON', csv: 'CSV' }}
        onChange={(s) => setFormat(s === 'json' || s === 'csv' ? s : 'markdown')}
        disabled={busy}
      />
      <Button size="toolbar" variant="outline" disabled={busy} onClick={() => void save()}>
        <Download />
        {t('orcaCjk.export', 'Export')}
      </Button>
      {error && (
        <p role="alert" className="wrap-anywhere text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}

function useRunHistory(api: OrcaCjkApi, running: boolean, onLive: () => void) {
  const t = useTranslate()
  const [runs, setRuns] = useState<CjkRunSummary[]>([])
  const [detail, setDetail] = useState<CjkRun>()
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [now, setNow] = useState(0)
  useEffect(() => {
    let disposed = false
    async function load() {
      const list: CjkRunSummary[] = []
      let before: string | undefined
      do {
        const page = await api.history({ before, limit: 200 })
        if (disposed) {
          return
        }
        list.push(...page)
        const next = page.at(-1)?.id
        if (!next || next === before || page.length < 200) {
          break
        }
        before = next
      } while (!disposed)
      if (!disposed) {
        setRuns(list)
        setNow(Date.now())
      }
    }
    setBusy(true)
    setError('')
    void load()
      .catch((reason) => {
        if (!disposed) {
          setError(actionError(t, reason))
        }
      })
      .finally(() => {
        if (!disposed) {
          setBusy(false)
        }
      })
    return () => {
      disposed = true
    }
  }, [api, t, refresh, running])
  async function act(run: CjkRunSummary, pin: boolean): Promise<void> {
    setBusy(true)
    setError('')
    try {
      if (pin) {
        await api.pinRun(run.id, !run.pinned)
        setRefresh((r) => r + 1)
      } else {
        const record = await api.getRun(run.id)
        if (!record) {
          setError(t('orcaCjk.noRun', 'Run no longer available. Refresh the history.'))
        } else if (record.status === 'running') {
          onLive()
        } else {
          setDetail(record)
        }
      }
    } catch (reason) {
      setError(actionError(t, reason))
    }
    setBusy(false)
  }
  return {
    runs,
    setRuns,
    detail,
    setDetail,
    busy,
    error,
    now,
    act,
    refresh: () => setRefresh((r) => r + 1)
  }
}

export function History({
  api,
  prices,
  onRetry,
  onDelete,
  onLive,
  running,
  onNew
}: {
  api: OrcaCjkApi
  prices: PriceEntry[]
  onRetry?: RetryStep
  onDelete: (id: string) => void
  running: boolean
  onLive: () => void
  onNew: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { runs, setRuns, detail, setDetail, busy, error, now, act, refresh } = useRunHistory(
    api,
    running,
    onLive
  )
  const [remove, setRemove] = useState<CjkRunSummary>()
  const [mode, setMode] = useState('all')
  const [status, setStatus] = useState('all')
  const [days, setDays] = useState('all')
  const modes = modeLabels(t)
  const statuses = runLabels(t)
  if (detail) {
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <Button size="xs" variant="ghost" onClick={() => setDetail(undefined)}>
            <ArrowLeft />
            {t('orcaCjk.history', 'History')}
          </Button>
          <p className="mr-auto text-xs text-muted-foreground">
            {new Date(detail.startedAt).toLocaleString(getIntlLocale())} · {modes[detail.mode]} ·{' '}
            {statuses[detail.status]}
          </p>
          <RunExport api={api} id={detail.id} />
        </div>
        <Results key={detail.id} run={detail} prices={prices} onRetry={onRetry} />
      </div>
    )
  }
  const cutoff = days === 'all' ? 0 : now - Number(days) * 86400000
  const filtered = runs.filter(
    (r) =>
      (mode === 'all' || r.mode === mode) &&
      (status === 'all' || r.status === status) &&
      r.createdAt >= cutoff
  )
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Choice
          label={t('orcaCjk.mode', 'Collaboration mode')}
          value={mode}
          onChange={setMode}
          choices={{ all: t('orcaCjk.allModes', 'All modes'), ...modes }}
        />
        <Choice
          label={t('orcaCjk.status', 'Status')}
          value={status}
          onChange={setStatus}
          choices={{ all: t('orcaCjk.allStates', 'All statuses'), ...statuses }}
        />
        <Choice
          label={t('orcaCjk.time', 'Time')}
          value={days}
          onChange={setDays}
          choices={{
            all: t('orcaCjk.allTime', 'All time'),
            '1': t('orcaCjk.day', 'Last 24 hours'),
            '7': t('orcaCjk.week', 'Last 7 days'),
            '30': t('orcaCjk.month', 'Last 30 days')
          }}
        />
        <Button
          className="ml-auto"
          variant="outline"
          size="toolbar"
          disabled={busy}
          onClick={refresh}
        >
          {t('orcaCjk.refresh', 'Refresh')}
        </Button>
      </div>
      {busy && (
        <div role="status">
          <LoadingSpinner />
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {!busy && !error && !filtered.length && (
        <div className="flex flex-wrap items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
          {runs.length
            ? t('orcaCjk.filteredEmpty', 'No runs match these filters.')
            : t('orcaCjk.noHistory', 'No runs yet.')}
          {!runs.length && (
            <Button variant="outline" size="sm" onClick={onNew}>
              {t('orcaCjk.newTask', 'New task')}
            </Button>
          )}
        </div>
      )}
      <div className="divide-y">
        {filtered.map((r) => (
          <div key={r.id} className="flex flex-wrap items-center gap-2 py-2">
            <Button
              variant="ghost-inset"
              size="menu"
              className="h-auto min-w-48 flex-1 text-left"
              disabled={busy}
              onClick={() => void act(r, false)}
            >
              <span className="flex w-full min-w-0 flex-col items-start gap-1 font-normal">
                <span className="flex max-w-full items-center gap-2 text-sm font-medium">
                  {r.pinned && <Pin />}
                  <span className="truncate">
                    {r.preview || new Date(r.createdAt).toLocaleString(getIntlLocale())}
                  </span>
                </span>
                <span className="text-xs whitespace-normal text-muted-foreground">
                  {r.preview && `${new Date(r.createdAt).toLocaleString(getIntlLocale())} · `}
                  {modes[r.mode]} · {statuses[r.status]} ·{' '}
                  {t('orcaCjk.historyStats', '{{members}} authors · {{calls}} attempts', {
                    members: r.memberCount,
                    calls: r.callsAttempted
                  })}{' '}
                  {r.usage?.total !== undefined && (
                    <>· {t('orcaCjk.totalTokens', '{{total}} tokens', { total: r.usage.total })} </>
                  )}
                  · {costText(t, r)}
                </span>
                {r.unknownCharges > 0 && (
                  <span className="text-xs whitespace-normal">
                    {t('orcaCjk.unknownCharges', 'Unconfirmed charges · {{count}}', {
                      count: r.unknownCharges
                    })}
                  </span>
                )}
              </span>
            </Button>
            <div className="flex gap-1">
              <Button
                variant="ghost"
                size="xs"
                disabled={busy || r.status === 'running'}
                onClick={() => void act(r, true)}
              >
                {r.pinned ? t('orcaCjk.unpin', 'Unpin') : t('orcaCjk.pin', 'Pin')}
              </Button>
              <Button
                variant="ghost-destructive"
                size="xs"
                disabled={busy || r.status === 'running'}
                onClick={() => setRemove(r)}
              >
                {t('orcaCjk.delete', 'Delete')}
              </Button>
            </div>
          </div>
        ))}
      </div>
      {remove && (
        <Confirm
          destructive
          label={t('orcaCjk.delete', 'Delete')}
          title={t('orcaCjk.deleteRun', 'Delete run?')}
          description={t(
            'orcaCjk.deleteRunConfirm',
            'Permanently remove the run from {{date}}, including its responses and events?',
            { date: new Date(remove.createdAt).toLocaleString(getIntlLocale()) }
          )}
          onClose={() => setRemove(undefined)}
          onConfirm={async () => {
            await api.deleteRun(remove.id)
            setRuns((prev) => prev.filter((r) => r.id !== remove.id))
            onDelete(remove.id)
          }}
        />
      )}
    </div>
  )
}
