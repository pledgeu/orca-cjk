import { useState } from 'react'
import { ArrowUp, FileText, Folder, Paperclip, Square, SquarePen, Terminal } from 'lucide-react'
import { getExecutionHostIdFromWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { OrcaCjkApi } from '#shared/orca-cjk'
import cjkIcon from '../../../../../resources/cjk.png'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { SecuritySurface } from '@/components/ui/security-surface'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { ChatHistory, ChatModels } from './CjkChatMenus'
import { ChatThread } from './CjkChatThread'
import { openCjk } from './CjkLauncher'
import { useCjkChat, type Chat, type ChatSession } from './use-cjk-chat'

type Props = { workspaceId: string; workspaceName: string; onTerminal: () => void }

function Attachments({ chat }: { chat: Chat }): React.JSX.Element | null {
  const t = useTranslate()
  const { documents, clear } = chat.selection
  if (!documents) {
    return null
  }
  return (
    <div className="space-y-1 px-2 pt-1 text-xs">
      <div className="flex items-start gap-2">
        <ul className="scrollbar-sleek flex max-h-24 min-w-0 flex-1 flex-wrap gap-1 overflow-y-auto">
          {documents.names.map((name) => (
            <li
              key={name}
              className="rounded-md border px-2 py-1 font-mono whitespace-pre-wrap wrap-anywhere"
            >
              <bdi>{name}</bdi>
            </li>
          ))}
        </ul>
        <Button variant="ghost" size="xs" disabled={chat.locked} onClick={clear}>
          {t('orcaCjk.clearDocuments', 'Clear selection')}
        </Button>
      </div>
      <p>
        {t(
          'orcaCjk.chatFiles',
          'The selected model receives file names and contents. It can run isolated JavaScript on these files. Results go in a new subfolder.'
        )}
      </p>
      <p className="text-muted-foreground">
        {t('orcaCjk.documentPlan', 'Files {{count}} · Up to {{calls}} requests', {
          count: documents.names.length,
          calls: chat.config.maxCalls
        })}
      </p>
    </div>
  )
}

function Composer({ chat }: { chat: Chat }): React.JSX.Element {
  const t = useTranslate()
  const { running, locked, draft, selection, key, config } = chat
  const local =
    getExecutionHostIdFromWorktreeHostIdentity(chat.workspaceId) === LOCAL_EXECUTION_HOST_ID
  const action = running
    ? t('orcaCjk.stop', 'Stop')
    : selection.documents
      ? t('orcaCjk.startDocuments', 'Send with documents')
      : t('orcaCjk.startSingle', 'Send')
  const prompt = chat.parentId
    ? t('orcaCjk.followUp', 'Ask a follow-up…')
    : t('orcaCjk.chatPrompt', 'Ask a question or describe a task…')
  return (
    <div className="mx-auto w-full max-w-3xl space-y-2">
      <div className="space-y-2 rounded-xl border border-border bg-card p-2.5 text-card-foreground shadow-xs focus-within:border-ring">
        <Attachments chat={chat} />
        <div className="px-2 py-1.5">
          <Textarea
            variant="composite"
            autoFocus
            data-testid="orca-cjk-chat-input"
            className="block max-h-44 min-h-14 field-sizing-content"
            rows={2}
            maxLength={64000}
            aria-label={prompt}
            placeholder={prompt}
            value={draft}
            onChange={(e) => {
              chat.setDraft(e.target.value)
              chat.setError('')
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                if (!e.repeat) {
                  void chat.send()
                }
              }
            }}
          />
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Button
            size="toolbar"
            variant="ghost"
            disabled={locked}
            onClick={() => void selection.choose()}
          >
            {selection.choosing && !selection.readingTask ? <LoadingSpinner /> : <Paperclip />}
            {t('orcaCjk.documents', 'Workspace documents')}
          </Button>
          {local && (
            <Button
              size="toolbar"
              variant="ghost"
              disabled={locked}
              onClick={() => void chat.readTask()}
            >
              {selection.readingTask ? <LoadingSpinner /> : <FileText />}
              {t('orcaCjk.taskFiles', 'Read TASK.md')}
            </Button>
          )}
          <div className="ml-auto flex min-w-0 max-w-full items-center gap-1.5">
            <ChatModels chat={chat} />
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  size="icon-round"
                  aria-label={action}
                  disabled={!running && (locked || !draft.trim() || !chat.profile)}
                  onClick={() => void (running ? chat.stop() : chat.send())}
                >
                  {running ? (
                    <Square className="size-3.5 fill-current" />
                  ) : chat.busy ? (
                    <LoadingSpinner />
                  ) : (
                    <ArrowUp className="size-5" />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {action}
              </TooltipContent>
            </Tooltip>
          </div>
        </div>
      </div>
      <div className="space-y-1 px-2 text-xs text-muted-foreground wrap-anywhere">
        {local && !selection.documents && !running && (
          <p>
            {t(
              'orcaCjk.taskFilesHint',
              'In TASK.md at the workspace root, link files in the same folder with Markdown, e.g. [Rules](rules.md).'
            )}
          </p>
        )}
        {selection.documents?.task && chat.turns.length > 0 && (
          <p>
            {t('orcaCjk.taskFilesSend', 'Sending starts a new chat without previous messages.')}
          </p>
        )}
        {chat.error && (
          <div className="flex flex-wrap items-center gap-2">
            <p role="alert" className="text-destructive">
              {chat.error}
            </p>
            <Button variant="ghost" size="xs" onClick={openCjk}>
              {t('orcaCjk.title', 'Models & Skills')}
            </Button>
          </div>
        )}
        {chat.profile && !key && (
          <p>
            {t(
              'orcaCjk.connectHint',
              'Connect a model to send your message. Your draft stays here.'
            )}
          </p>
        )}
        {key && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span>{key.baseUrl}</span>
            {!!config.skills.length && (
              <span>· {config.skills.map((skill) => skill.name).join(' · ')}</span>
            )}
            {chat.singleTurn ? (
              <span>{t('orcaCjk.singleTurnHint', 'Single turn · Chat text is not saved.')}</span>
            ) : chat.newConnection ? (
              <span>
                {t('orcaCjk.keyChanged', 'Sending with a different key starts a new chat.')}
              </span>
            ) : (
              chat.parentId && (
                <span>{t('orcaCjk.contextHint', 'Includes up to 12 previous turns.')}</span>
              )
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function WorkspaceChat({
  api,
  sessions,
  workspaceId,
  workspaceName,
  onTerminal
}: Props & { api: OrcaCjkApi; sessions: Map<string, ChatSession> }): React.JSX.Element {
  const t = useTranslate()
  const chat = useCjkChat(api, workspaceId, sessions)
  const empty = !chat.turns.length
  return (
    <SecuritySurface>
      <div
        data-testid="orca-cjk-chat"
        className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground"
      >
        <header className="flex shrink-0 flex-wrap items-center gap-1 px-4 py-2">
          <div className="mr-auto flex min-w-0 flex-1 items-center gap-2 px-1 text-sm font-medium">
            <Folder className="size-4 shrink-0 text-muted-foreground" />
            <span className="truncate">{workspaceName}</span>
          </div>
          <Button variant="ghost" size="toolbar" disabled={chat.locked} onClick={chat.reset}>
            <SquarePen />
            {t('orcaCjk.newChat', 'New chat')}
          </Button>
          <ChatHistory chat={chat} />
          <Button variant="ghost-muted" size="toolbar" onClick={onTerminal}>
            <Terminal />
            {t('orcaCjk.developerView', 'Developer view')}
          </Button>
        </header>
        {!empty && <ChatThread turns={chat.turns} />}
        <div
          key="composer"
          className={cn(
            'scrollbar-sleek flex min-h-0 flex-col overflow-y-auto px-5 py-4',
            empty ? 'flex-1' : 'max-h-[60%] shrink-0'
          )}
        >
          <div className={cn('w-full', empty && 'my-auto pb-12')}>
            {empty && (
              <div className="mb-7 space-y-3 text-center">
                <img src={cjkIcon} alt="" draggable={false} className="mx-auto size-14" />
                <h1 className="text-2xl font-semibold">
                  {t('orcaCjk.chatHeading', 'What would you like to work on?')}
                </h1>
              </div>
            )}
            <Composer chat={chat} />
          </div>
        </div>
      </div>
    </SecuritySurface>
  )
}

export function CjkChat(props: Props): React.JSX.Element | null {
  const [sessions] = useState(() => new Map<string, ChatSession>())
  const api = window.api.orcaCjk
  return api ? (
    <WorkspaceChat {...props} key={props.workspaceId} api={api} sessions={sessions} />
  ) : null
}
