import { useEffect, useEffectEvent, useState } from 'react'
import { ArrowLeft, Play, Square, Workflow } from 'lucide-react'
import { toast } from 'sonner'
import type { CjkConfig, CjkProfile, CjkRun, OrcaCjkApi } from '#shared/orca-cjk'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import { stripIpcInvokeWrapper } from '@/runtime/errors/ipc-invoke-wrapper'
import { Connection } from './CjkConnection'
import { Results } from './CjkResults'
import { Team, activeAuthors, initialConfig, plannedCalls } from './CjkTeam'
import { Limits } from './CjkLimits'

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
  const [profile, setProfile] = useState<CjkProfile>()
  const [models, setModels] = useState<Record<string, string[]>>({})
  const [config, setConfig] = useState(() => initialConfig(t))
  const [prompt, setPrompt] = useState('')
  const [run, setRun] = useState<CjkRun | null>(null)
  const [snapshot, setSnapshot] = useState<{
    runId: string
    config: CjkConfig
    keys: CjkProfile['keys']
    prompt: string
  }>()
  const [viewResults, setViewResults] = useState(false)
  const [editing, setEditing] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [busy, setBusy] = useState(false)
  const [attempted, setAttempted] = useState(false)
  const [error, setError] = useState('')
  const [load, setLoad] = useState(0)

  const reportLoadError = useEffectEvent((reason: unknown) =>
    setError(
      stripIpcInvokeWrapper(reason, t('orcaCjk.loadError', 'Could not read local settings.'))
    )
  )

  useEffect(() => {
    let disposed = false
    let observed = false
    const unsubscribe = api.onProgress((next) => {
      observed = true
      setRun(next)
      setViewResults(true)
    })
    void Promise.all([api.profile(), api.current()])
      .then(([initial, current]) => {
        if (disposed) {
          return
        }
        setProfile(initial)
        setEditing(!initial.keys.length)
        if (initial.config) {
          setConfig(initial.config)
        }
        if (!observed && current) {
          setRun(current)
          setViewResults(current.status === 'running')
        }
      })
      .catch((reason) => {
        if (!disposed) {
          reportLoadError(reason)
        }
      })
    return () => {
      disposed = true
      unsubscribe()
    }
  }, [api, load])

  const running = run?.status === 'running'
  const authors = activeAuthors(config)
  const participants = config.mode === 'single' ? authors : [...authors, config.editor]
  const modelCount = new Set(participants.map((m) => m.model.trim()).filter(Boolean)).size
  const calls = plannedCalls(config)

  async function submit(start: boolean): Promise<void> {
    if (!profile || busy || connecting || running) {
      return
    }
    setError('')
    if (start) {
      setAttempted(true)
      if (editing || !profile.keys.length) {
        setError(t('orcaCjk.applyFirst', 'Connect first or cancel adding the key.'))
        return
      }
      if (
        participants.some(
          (m) => !profile.keys.some((k) => k.id === (m.keyId ?? 'default')) || !m.model.trim()
        )
      ) {
        setError(
          t('orcaCjk.missingModel', 'Choose a key and enter a model ID for each participant.')
        )
        return
      }
      if (!prompt.trim()) {
        setError(t('orcaCjk.missingPrompt', 'Enter a task for this run.'))
        return
      }
      if (calls > config.maxCalls) {
        setError(
          t(
            'orcaCjk.overBudget',
            'This run requires {{calls}} requests. Increase the request limit or adjust the team.',
            { calls }
          )
        )
        return
      }
    }

    setBusy(true)
    try {
      if (start) {
        const started = await api.start({ ...config, prompt })
        setSnapshot({ runId: started.id, config, keys: profile.keys, prompt })
        setRun((previous) => (previous?.id === started.id ? previous : started))
        setViewResults(true)
        setAttempted(false)
      } else {
        await api.saveConfig(config)
        toast.success(t('orcaCjk.saved', 'Saved members and skills on this device'))
      }
    } catch (reason) {
      setError(
        stripIpcInvokeWrapper(
          reason,
          t('orcaCjk.actionError', 'The operation failed. Check your local settings.')
        )
      )
    } finally {
      setBusy(false)
    }
  }
  async function stop(memberId?: string): Promise<void> {
    if (!run) {
      return
    }
    try {
      await api.cancel(run.id, memberId)
    } catch (reason) {
      setError(stripIpcInvokeWrapper(reason, t('orcaCjk.stopError', 'Could not stop this run.')))
    }
  }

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
                        { members: authors.length, models: modelCount, calls }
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
          </>
        ) : (
          <div className="flex items-center gap-3 p-6 text-sm">
            {error ? (
              <>
                <p role="alert">{error}</p>
                <Button
                  variant="outline"
                  onClick={() => {
                    setError('')
                    setLoad(load + 1)
                  }}
                >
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
