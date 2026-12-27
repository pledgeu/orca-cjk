import { Play, Square } from 'lucide-react'
import type { OrcaCjkApi } from '#shared/orca-cjk'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { activeAuthors } from './CjkTeam'
import { RunExport } from './CjkHistory'
import { runLabels, sensitivityLabels } from './cjk-run-labels'
import type { useCjkWorkbench } from './use-cjk-workbench'

type Workbench = ReturnType<typeof useCjkWorkbench>

export function Actions({
  api,
  workbench: w
}: {
  api: OrcaCjkApi
  workbench: Workbench
}): React.JSX.Element | null {
  const t = useTranslate()
  const {
    page,
    run,
    running,
    stop,
    authorCount,
    modelCount,
    calls,
    busy,
    connecting,
    submit,
    config,
    error
  } = w
  if (!running && page !== 'results' && page !== 'setup' && !error) {
    return null
  }
  const authors = activeAuthors(config)
  const { documents, choosing } = w.selection
  const participants = config.mode === 'single' ? authors : [...authors, config.editor]
  const recipients = Array.from(
    new Set(
      participants
        .map((member) => w.profile?.keys.find((k) => k.id === (member.keyId ?? 'default'))?.baseUrl)
        .filter(Boolean)
    )
  )
  return (
    <div className="space-y-2 border-t px-5 py-3">
      {error && (
        <p role="alert" className="text-xs text-destructive wrap-anywhere">
          {error}
        </p>
      )}
      {page === 'setup' && !running && recipients.length > 0 && (
        <p className="scrollbar-sleek max-h-16 overflow-auto text-xs text-muted-foreground wrap-anywhere">
          <span className="font-medium text-foreground">
            {sensitivityLabels(t)[config.sensitivity ?? 'personal']}
          </span>{' '}
          ·{' '}
          {documents
            ? t(
                'orcaCjk.documentPrivacy',
                'This gateway sends the task, assigned skills and selected file names and contents to the first member’s model.'
              )
            : t(
                'orcaCjk.privacy',
                'These gateways receive the task, assigned skills and any drafts or reviews needed for each step.'
              )}{' '}
          {recipients.join(' · ')}
        </p>
      )}
      {run && (running || page === 'results') ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div role="status" className="flex items-center gap-2 text-sm">
            {running && <LoadingSpinner className="size-4" />}
            {runLabels(t)[run.status]} ·{' '}
            {t('orcaCjk.callsSent', 'Requests sent · {{calls}}', { calls: run.calls })}
          </div>
          {running ? (
            <div className="flex gap-2">
              {page !== 'results' && (
                <Button variant="ghost" size="sm" onClick={() => w.setPage('results')}>
                  {t('orcaCjk.results', 'Results')}
                </Button>
              )}
              <Button size="sm" variant="outline" onClick={() => void stop()}>
                <Square className="size-3" />
                {t('orcaCjk.stopAll', 'Stop all')}
              </Button>
            </div>
          ) : (
            <>
              <RunExport api={api} id={run.id} />
              <Button
                size="sm"
                onClick={() => {
                  w.setPage('setup')
                  if (w.prompt === run.prompt) {
                    w.setPrompt('')
                  }
                  w.setError('')
                }}
              >
                {w.prompt && w.prompt !== run.prompt
                  ? t('orcaCjk.back', 'Back to setup')
                  : t('orcaCjk.newTask', 'New task')}
              </Button>
            </>
          )}
        </div>
      ) : page === 'setup' ? (
        <div className="flex flex-wrap items-center gap-2">
          <div className="mr-auto">
            <p className={calls > config.maxCalls ? 'text-sm text-destructive' : 'text-sm'}>
              {documents
                ? t('orcaCjk.documentPlan', 'Files {{count}} · Up to {{calls}} requests', {
                    count: documents.names.length,
                    calls: config.maxCalls || '–'
                  })
                : t(
                    'orcaCjk.plan',
                    'Authors {{members}} · Model IDs {{models}} · Planned requests {{calls}}',
                    { members: authorCount, models: modelCount, calls }
                  )}
            </p>
            <p className="text-xs text-muted-foreground">
              {t(
                'orcaCjk.costNote',
                'Limits apply to request counts. Check your gateway for charges.'
              )}
            </p>
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={busy || connecting || choosing}
            onClick={() => void submit(false)}
          >
            {t('orcaCjk.save', 'Save setup')}
          </Button>
          <Button
            size="sm"
            disabled={busy || connecting || choosing}
            onClick={() => void submit(true)}
          >
            {busy ? <LoadingSpinner /> : <Play />}
            {documents
              ? t('orcaCjk.startDocuments', 'Send with documents')
              : config.mode === 'single'
                ? t('orcaCjk.startSingle', 'Send')
                : t('orcaCjk.start', 'Run team')}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
