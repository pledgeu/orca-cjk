import { useEffect, useEffectEvent, useState } from 'react'
import { toast } from 'sonner'
import type { CjkConfig, CjkProfile, CjkRun, OrcaCjkApi } from '#shared/orca-cjk'
import { useTranslate } from '@/i18n/use-translate'
import { stripIpcInvokeWrapper } from '@/runtime/errors/ipc-invoke-wrapper'
import { activeAuthors, initialConfig, plannedCalls } from './CjkTeam'

export function useCjkWorkbench(api: OrcaCjkApi) {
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

  return {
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
    busy,
    attempted,
    error,
    setError,
    reload: () => {
      setError('')
      setLoad(load + 1)
    },
    running,
    authorCount: authors.length,
    modelCount,
    calls,
    submit,
    stop
  }
}
