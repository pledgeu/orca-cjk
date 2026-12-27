import { ArrowLeft, Play, Square, Workflow } from 'lucide-react'
import type { OrcaCjkApi } from '#shared/orca-cjk'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import { Connection } from './CjkConnection'
import { Results } from './CjkResults'
import { Team } from './CjkTeam'
import { useCjkWorkbench } from './use-cjk-workbench'
import { Limits } from './CjkLimits'

function WorkbenchActions({
  workbench
}: {
  workbench: ReturnType<typeof useCjkWorkbench>
}): React.JSX.Element {
  const t = useTranslate()
  const {
    error,
    viewResults,
    run,
    running,
    stop,
    setViewResults,
    setPrompt,
    setError,
    authorCount,
    modelCount,
    calls,
    busy,
    connecting,
    submit,
    config
  } = workbench
  return (
    <div className="space-y-2 border-t px-5 py-4">
      {error && (
        <p role="alert" className="wrap-anywhere text-xs text-destructive">
          {error}
        </p>
      )}
      {viewResults && run ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div role="status" className="flex items-center gap-2 text-sm">
            {running && <LoadingSpinner className="size-4" />}
            {
              {
                running: t('orcaCjk.running', 'Running'),
                completed: t('orcaCjk.completed', 'Completed'),
                failed: t('orcaCjk.incomplete', 'Incomplete'),
                cancelled: t('orcaCjk.cancelled', 'Canceled')
              }[run.status]
            }{' '}
            · {t('orcaCjk.callsSent', 'Requests sent · {{calls}}', { calls: run.calls })}
          </div>
          {running ? (
            <Button size="sm" variant="outline" onClick={() => void stop()}>
              <Square className="size-3" />
              {t('orcaCjk.stopAll', 'Stop all')}
            </Button>
          ) : (
            <Button
              size="sm"
              onClick={() => {
                setViewResults(false)
                setPrompt('')
                setError('')
              }}
            >
              {t('orcaCjk.newTask', 'New task')}
            </Button>
          )}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <div className="mr-auto">
            <p className="text-sm">
              {t(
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
            disabled={busy || connecting}
            onClick={() => void submit(false)}
          >
            {t('orcaCjk.save', 'Save setup')}
          </Button>
          <Button size="sm" disabled={busy || connecting} onClick={() => void submit(true)}>
            {busy ? <LoadingSpinner /> : <Play />}
            {config.mode === 'single'
              ? t('orcaCjk.startSingle', 'Send')
              : t('orcaCjk.start', 'Run team')}
          </Button>
        </div>
      )}
    </div>
  )
}

export default function CjkWorkbench({
  api,
  open,
  onOpenChange
}: {
  api: OrcaCjkApi
  open: boolean
  onOpenChange: (open: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const workbench = useCjkWorkbench(api)
  const {
    profile,
    setProfile,
    models,
    setModels,
    config,
    setConfig,
    prompt,
    setPrompt,
    run,
    snapshot,
    viewResults,
    setViewResults,
    editing,
    setEditing,
    connecting,
    setConnecting,
    attempted,
    error,
    setError,
    reload,
    running,
    stop
  } = workbench
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="orca-cjk-dialog"
        size="flush"
        surface="security"
        className="flex max-h-[calc(100dvh-4rem)] flex-col overflow-hidden sm:max-w-[min(54rem,calc(100vw-2rem))]"
      >
        <div className="flex flex-wrap items-center gap-3 border-b px-5 py-4 pr-12">
          <Workflow className="size-4" />
          <DialogTitle className="mr-auto">{t('orcaCjk.title', 'Models & Skills')}</DialogTitle>
          <DialogDescription className="sr-only">
            {t(
              'orcaCjk.description',
              'Assign models and skills to work together on a text task using your gateway.'
            )}
          </DialogDescription>
          {run && !running && (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => {
                setViewResults(!viewResults)
                setError('')
              }}
            >
              {viewResults && <ArrowLeft />}
              {viewResults
                ? t('orcaCjk.back', 'Back to setup')
                : t('orcaCjk.previous', 'Last result')}
            </Button>
          )}
        </div>
        {profile ? (
          <>
            <div
              key={viewResults ? 'results' : 'settings'}
              className="scrollbar-sleek min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4"
            >
              {viewResults && run ? (
                <Results
                  run={run}
                  snapshot={snapshot?.runId === run.id ? snapshot : undefined}
                  onStop={(id) => void stop(id)}
                />
              ) : (
                <>
                  <Connection
                    api={api}
                    profile={profile}
                    editing={editing}
                    onEdit={(value) => {
                      setEditing(value)
                      setError('')
                    }}
                    onProfile={setProfile}
                    models={models}
                    onModels={(id, list) => setModels((prev) => ({ ...prev, [id]: list }))}
                    busy={connecting}
                    onBusy={setConnecting}
                  />
                  <Team
                    config={config}
                    keys={profile.keys}
                    models={models}
                    attempted={attempted}
                    onChange={(next) => {
                      setConfig(next)
                      setError('')
                    }}
                  />
                  <Limits config={config} onChange={setConfig} />
                  <div className="space-y-2">
                    <Label htmlFor="cjk-task">{t('orcaCjk.prompt', 'Task')}</Label>
                    <Textarea
                      id="cjk-task"
                      className="min-h-24 resize-y"
                      maxLength={64000}
                      placeholder={t(
                        'orcaCjk.promptPlaceholder',
                        'Describe the goal, supporting materials and expected output…'
                      )}
                      value={prompt}
                      aria-invalid={attempted && !prompt.trim()}
                      onChange={(e) => {
                        setPrompt(e.target.value)
                        setError('')
                      }}
                    />
                  </div>
                </>
              )}
            </div>
            <WorkbenchActions workbench={workbench} />
          </>
        ) : (
          <div className="flex items-center gap-3 p-6 text-sm">
            {error ? (
              <>
                <p role="alert">{error}</p>
                <Button variant="outline" onClick={reload}>
                  {t('orcaCjk.retry', 'Reload')}
                </Button>
              </>
            ) : (
              <>
                <LoadingSpinner className="size-4" />
                {t('orcaCjk.loading', 'Loading your settings…')}
              </>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
