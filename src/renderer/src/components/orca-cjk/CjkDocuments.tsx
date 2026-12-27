import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { Paperclip } from 'lucide-react'
import { minimumDocumentCalls, type OrcaCjkApi } from '#shared/orca-cjk'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { actionError } from './CjkControls'

type Selection = Awaited<ReturnType<OrcaCjkApi['readTaskDocuments']>> & {
  task: boolean
  minimumCalls: number
}

export function useCjkDocuments(
  api: OrcaCjkApi,
  enabled: boolean,
  setError: (message: string) => void
) {
  const t = useTranslate()
  const [documents, setDocuments] = useState<Selection | null>(null)
  const [pending, setPending] = useState<'task' | 'manual' | null>(null)
  const session = useRef<AbortSignal | null>(null)
  const reportError = useEffectEvent((reason: unknown) => setError(actionError(t, reason)))

  useEffect(() => {
    if (!enabled) {
      return
    }
    const controller = new AbortController()
    session.current = controller.signal
    return () => {
      controller.abort()
      setDocuments(null)
      setPending(null)
    }
  }, [enabled])

  useEffect(() => {
    if (!documents) {
      return
    }
    return () => {
      void api.clearDocuments(documents.id).catch((reason) => reportError(reason))
    }
  }, [api, documents])

  async function choose(workspaceId?: string): Promise<boolean> {
    const signal = session.current
    if (!signal || signal.aborted || pending) {
      return false
    }
    setError('')
    const task = workspaceId !== undefined
    setPending(task ? 'task' : 'manual')
    try {
      const next = task ? await api.readTaskDocuments(workspaceId) : await api.chooseDocuments()
      if (next && signal.aborted) {
        await api.clearDocuments(next.id)
      } else if (next) {
        setDocuments({ ...next, task, minimumCalls: minimumDocumentCalls(next.names) })
        setPending(null)
        return true
      }
    } catch (reason) {
      if (!signal.aborted) {
        setError(actionError(t, reason))
      }
    }
    if (!signal.aborted) {
      setPending(null)
    }
    return false
  }

  function clear() {
    setError('')
    setDocuments(null)
  }

  return {
    documents: enabled ? documents : null,
    choosing: pending !== null,
    readingTask: pending === 'task',
    choose,
    clear
  }
}

export function Documents({
  selection,
  disabled
}: {
  selection: ReturnType<typeof useCjkDocuments>
  disabled: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const { documents, choosing, choose } = selection
  return (
    <div className="space-y-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="toolbar"
          disabled={disabled || choosing}
          onClick={() => void choose()}
        >
          {choosing ? <LoadingSpinner /> : <Paperclip />}
          {t('orcaCjk.documents', 'Workspace documents')}
        </Button>
        <p className="mr-auto text-muted-foreground">
          {t(
            'orcaCjk.documentTypes',
            'Choose 1–12 UTF-8 files from one folder (.md, .txt, .csv, .json), up to 256 KiB total.'
          )}
        </p>
        {documents && (
          <Button
            variant="ghost"
            size="xs"
            disabled={disabled || choosing}
            onClick={selection.clear}
          >
            {t('orcaCjk.clearDocuments', 'Clear selection')}
          </Button>
        )}
      </div>
      {documents && (
        <div className="space-y-2" role="status">
          <ul className="flex flex-wrap gap-1.5 font-mono select-text">
            {documents.names.map((name) => (
              <li
                key={name}
                className="rounded-md border px-2 py-1 whitespace-pre-wrap wrap-anywhere"
              >
                <bdi>{name}</bdi>
              </li>
            ))}
          </ul>
          <p>
            {t(
              'orcaCjk.documentOutput',
              'Results go only in a new subfolder alongside the originals. Choose files again for each run.'
            )}
          </p>
          <p className="text-muted-foreground">
            {t(
              'orcaCjk.documentLimit',
              'Use at least 2 requests for drafts and review, or 3 for multiple CSVs. We recommend 6 or more for isolated JavaScript. Streaming is off.'
            )}
          </p>
        </div>
      )}
    </div>
  )
}
