import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { Paperclip } from 'lucide-react'
import type { OrcaCjkApi } from '#shared/orca-cjk'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { actionError } from './CjkControls'

type Selection = Awaited<ReturnType<OrcaCjkApi['chooseDocuments']>>
export const MIN_DOCUMENT_CALLS = 3

export function useCjkDocuments(
  api: OrcaCjkApi,
  enabled: boolean,
  setError: (message: string) => void
) {
  const t = useTranslate()
  const [documents, setDocuments] = useState<Selection>(null)
  const [choosing, setChoosing] = useState(false)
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
      setChoosing(false)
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

  async function choose(): Promise<void> {
    const signal = session.current
    if (!signal || signal.aborted || choosing) {
      return
    }
    setError('')
    setChoosing(true)
    try {
      const next = await api.chooseDocuments()
      if (next && signal.aborted) {
        await api.clearDocuments(next.id)
      } else if (next) {
        setDocuments(next)
      }
    } catch (reason) {
      if (!signal.aborted) {
        setError(actionError(t, reason))
      }
    } finally {
      if (!signal.aborted) {
        setChoosing(false)
      }
    }
  }

  function clear() {
    setError('')
    setDocuments(null)
  }

  return { documents: enabled ? documents : null, choosing, choose, clear }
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
              'In Advanced, allow at least 3 requests to read, draft and verify. We recommend 6 or more. Streaming is off for this run.'
            )}
          </p>
        </div>
      )}
    </div>
  )
}
