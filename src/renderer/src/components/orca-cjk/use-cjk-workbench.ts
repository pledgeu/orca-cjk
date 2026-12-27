import { useEffect, useEffectEvent, useMemo, useState } from 'react'
import { toast } from 'sonner'
import type {
  CjkConfig,
  CjkProfile,
  CjkRun,
  CjkSkill,
  CjkStep,
  OrcaCjkApi,
  PriceEntry
} from '#shared/orca-cjk'
import { cjkPlannedCalls } from '#shared/orca-cjk-cost'
import { useTranslate } from '@/i18n/use-translate'
import { stripIpcInvokeWrapper } from '@/runtime/errors/ipc-invoke-wrapper'
import { activeAuthors, initialConfig } from './CjkTeam'
import { actionError } from './CjkControls'
import { MIN_DOCUMENT_CALLS, useCjkDocuments } from './CjkDocuments'
import { changedSkills } from './CjkSkills'

function newest(previous: CjkRun | null, next: CjkRun): CjkRun {
  if (!previous) {
    return next
  }
  if (previous.id === next.id) {
    return next.seq > previous.seq ? next : previous
  }
  return next.startedAt >= previous.startedAt ? next : previous
}

function validLimits(config: CjkConfig): boolean {
  const within = (value: number, min: number, max: number) =>
    Number.isInteger(value) && value >= min && value <= max
  return (
    within(config.concurrency, 1, 12) &&
    within(config.maxCalls, 1, 145) &&
    within(config.timeoutMs ?? 180000, 1000, 1800000) &&
    within(config.maxWaitMs ?? 30000, 0, 300000) &&
    within(config.seed ?? 0, -2147483648, 2147483647) &&
    (config.temperature === undefined || (config.temperature >= 0 && config.temperature <= 2))
  )
}

function useWorkbenchData(api: OrcaCjkApi, open: boolean) {
  const t = useTranslate()
  const [profile, setProfile] = useState<CjkProfile>()
  const [config, setConfig] = useState(() => initialConfig(t))
  const [run, setRun] = useState<CjkRun | null>(null)
  const [page, setPage] = useState('setup')
  const [prices, setPrices] = useState<PriceEntry[]>([])
  const [library, setLibrary] = useState<CjkSkill[]>([])
  const [error, setError] = useState('')
  const [load, setLoad] = useState(0)
  const reportLoadError = useEffectEvent((reason: unknown) =>
    setError(
      stripIpcInvokeWrapper(reason, t('orcaCjk.loadError', 'Could not read local settings.'))
    )
  )
  const initialize = useEffectEvent((initial: CjkProfile, current: CjkRun | null) => {
    if (!profile) {
      if (initial.config) {
        setConfig(initial.config)
      }
      if (!initial.keys.length) {
        setPage('connections')
      }
    }
    setProfile(initial)
    if (current) {
      setRun((previous) => newest(previous, current))
      if (current.status === 'running' || (!profile && current.status === 'interrupted')) {
        setPage('results')
      }
    }
  })
  useEffect(() => {
    if (!open) {
      return
    }
    let disposed = false
    const unsubscribe = api.onProgress((next) => setRun((previous) => newest(previous, next)))
    function read<T>(request: Promise<T>, apply: (value: T) => void) {
      void request
        .then((value) => {
          if (!disposed) {
            apply(value)
          }
        })
        .catch((reason) => {
          if (!disposed) {
            reportLoadError(reason)
          }
        })
    }
    read(Promise.all([api.profile(), api.current()]), ([initial, current]) =>
      initialize(initial, current)
    )
    read(api.prices(), setPrices)
    read(api.listSkills(), setLibrary)
    return () => {
      disposed = true
      unsubscribe()
    }
  }, [api, load, open])

  const running = run?.status === 'running'
  useEffect(() => {
    if (!open || !run?.id || running) {
      return
    }
    let disposed = false
    void api
      .profile()
      .then((next) => {
        if (!disposed) {
          setProfile(next)
        }
      })
      .catch((reason) => {
        if (!disposed) {
          reportLoadError(reason)
        }
      })
    return () => {
      disposed = true
    }
  }, [open, api, run?.id, running])

  const models = useMemo(
    () =>
      Object.fromEntries(profile?.keys.map((k) => [k.id, k.models?.map((m) => m.id) ?? []]) ?? []),
    [profile]
  )
  return {
    profile,
    setProfile,
    models,
    config,
    setConfig,
    run,
    setRun,
    page,
    setPage,
    prices,
    setPrices,
    library,
    setLibrary,
    error,
    setError,
    reload: () => {
      setError('')
      setLoad(load + 1)
    },
    running
  }
}

export function useCjkWorkbench(api: OrcaCjkApi, open: boolean) {
  const t = useTranslate()
  const { setRun, ...data } = useWorkbenchData(api, open)
  const { profile, config, setPage, setError, library, setLibrary, run, running } = data
  const [prompt, setPrompt] = useState('')
  const [confirmed, setConfirmed] = useState<string[]>([])
  const [connecting, setConnecting] = useState(false)
  const [busy, setBusy] = useState(false)
  const [attempted, setAttempted] = useState(false)
  const selection = useCjkDocuments(api, open && config.mode === 'single' && !running, setError)
  const { documents } = selection
  const authors = activeAuthors(config)
  const participants = config.mode === 'single' ? authors : [...authors, config.editor]
  const modelCount = new Set(participants.map((m) => m.model.trim()).filter(Boolean)).size
  const calls = documents ? MIN_DOCUMENT_CALLS : cjkPlannedCalls(config)
  function changes(skills: CjkSkill[]) {
    return changedSkills(config, skills).filter(
      ({ saved, key }) =>
        participants.some((m) => m.skillIds.includes(saved.id)) && !confirmed.includes(key)
    )
  }
  function showRun(next: CjkRun) {
    setRun((previous) => newest(previous, next))
    setPage('results')
    setAttempted(false)
    setConfirmed([])
    setError('')
  }
  async function submit(start: boolean): Promise<void> {
    if (!profile || busy || connecting || running || selection.choosing) {
      return
    }
    setError('')
    if (!validLimits(config)) {
      setError(
        t('orcaCjk.invalidLimits', 'Check the request limit, concurrency and advanced options.')
      )
      return
    }
    if (start) {
      setAttempted(true)
      if (!profile.keys.length) {
        setPage('connections')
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
          documents
            ? t(
                'orcaCjk.documentBudget',
                'In Advanced, raise the request limit to at least {{calls}}.',
                { calls }
              )
            : t(
                'orcaCjk.overBudget',
                'This run requires {{calls}} requests. Increase the request limit or adjust the team.',
                { calls }
              )
        )
        return
      }
    }
    setBusy(true)
    await sendOrSave(start)
      .catch((reason: unknown) => setError(actionError(t, reason)))
      .finally(() => setBusy(false))
  }
  async function sendOrSave(start: boolean): Promise<void> {
    if (start) {
      if (config.skills.some((s) => s.source)) {
        const fresh = await api.listSkills()
        setLibrary(fresh)
        if (changes(fresh).length) {
          setError(
            t('orcaCjk.chooseVersion', 'Choose which version of each changed skill to send.')
          )
          return
        }
      }
      if (documents) {
        try {
          showRun(await api.start({ ...config, prompt, documentsId: documents.id, stream: false }))
        } finally {
          selection.clear()
        }
      } else {
        showRun(await api.start({ ...config, prompt }))
      }
    } else {
      await api.saveConfig(config)
      toast.success(t('orcaCjk.saved', 'Saved members and skills on this device'))
    }
  }
  async function retry(source: CjkRun, step: CjkStep): Promise<void> {
    if (running || busy || connecting || source.workspace) {
      return
    }
    setBusy(true)
    await api
      .retryStep(source.id, step.seq, step.status === 'needs_repair')
      .then(showRun)
      .finally(() => setBusy(false))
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
    ...data,
    selection,
    prompt,
    setPrompt,
    changes: changes(library),
    keepVersion: (key: string) => setConfirmed((prev) => [...prev, key]),
    connecting,
    setConnecting,
    busy,
    attempted,
    authorCount: authors.length,
    modelCount,
    calls,
    submit,
    stop,
    retry: running || connecting ? undefined : retry,
    forget: (id: string) => setRun((prev) => (prev?.id === id ? null : prev))
  }
}
