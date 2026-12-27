import { memo, useLayoutEffect, useRef } from 'react'
import { WorkspaceSteps } from './CjkWorkspaceSteps'
import type { CjkRun } from '#shared/orca-cjk'
import { NativeChatMarkdown } from '@/components/native-chat/markdown/NativeChatMarkdown'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { CopyText, OutputDirectory } from './CjkControls'
import { interruptedText, runError, runLabels, stepError } from './cjk-run-labels'

const ChatTurn = memo(function ChatTurn({ run }: { run: CjkRun }) {
  const t = useTranslate()
  const running = run.status === 'running'
  const last = run.steps.at(-1)
  const hasTools = run.workspace || run.repository
  const answer = run.answer ?? (hasTools ? undefined : last?.text)
  const error =
    run.status === 'interrupted'
      ? interruptedText(t, run)
      : ((last && stepError(t, last)) ?? runError(t, run))
  return (
    <article className="space-y-5 text-sm leading-relaxed select-text wrap-anywhere">
      {run.prompt && (
        <div
          dir="auto"
          className="ml-auto w-fit max-w-[85%] rounded-xl bg-muted px-4 py-2.5 whitespace-pre-wrap"
        >
          {run.prompt}
        </div>
      )}
      <div className="space-y-3">
        {hasTools && <WorkspaceSteps run={run} />}
        {answer && (
          <NativeChatMarkdown
            variant="document"
            renderImages={false}
            content={answer}
            streaming={running}
          />
        )}
        {run.outputDirectory && <OutputDirectory path={run.outputDirectory} />}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {!run.prompt && !answer && !running && !error && (
          <p className="text-muted-foreground">
            {t(
              'orcaCjk.chatNoBody',
              'This conversation has no saved text. Your next message starts a new chat.'
            )}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {running && <LoadingSpinner className="size-3.5" />}
          {last?.model ?? run.snapshot?.members[0]?.model}
          {running && <span role="status">{t('orcaCjk.answering', 'Responding…')}</span>}
          {!running && !answer && runLabels(t)[run.status]}
          {answer && !running && (
            <CopyText text={answer} label={t('orcaCjk.copy', 'Copy answer')} />
          )}
        </div>
      </div>
    </article>
  )
})

export function ChatThread({ turns }: { turns: CjkRun[] }): React.JSX.Element {
  const scroll = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const tail = turns.at(-1)
  useLayoutEffect(() => {
    follow.current = true
  }, [tail?.id])
  useLayoutEffect(() => {
    const area = scroll.current
    if (area && follow.current) {
      area.scrollTop = area.scrollHeight
    }
  }, [tail])
  return (
    <div
      ref={scroll}
      className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto px-5"
      onScroll={(event) => {
        const area = event.currentTarget
        follow.current = area.scrollHeight - area.scrollTop - area.clientHeight < 48
      }}
    >
      <div className="mx-auto w-full max-w-3xl space-y-9 py-6">
        {turns.map((run) => (
          <ChatTurn key={run.id} run={run} />
        ))}
      </div>
    </div>
  )
}
