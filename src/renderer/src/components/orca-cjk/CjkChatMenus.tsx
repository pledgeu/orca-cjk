import { useEffect, useState } from 'react'
import { Check, ChevronDown, History, KeyRound, SlidersHorizontal } from 'lucide-react'
import type { CjkRunSummary } from '#shared/orca-cjk'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { Connection } from './CjkConnection'
import { actionError, Choice } from './CjkControls'
import { openCjk } from './CjkLauncher'
import { runLabels } from './cjk-run-labels'
import type { Chat } from './use-cjk-chat'

export function ChatHistory({ chat }: { chat: Chat }): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const [open, setOpen] = useState(false)
  const [list, setList] = useState<CjkRunSummary[]>()
  const { api, workspaceId, setError } = chat
  useEffect(() => {
    if (!open) {
      return
    }
    let closed = false
    void api
      .history({ workspaceId, limit: 200 })
      .then((items) => {
        if (!closed) {
          const runs = items.filter((r) => r.workspaceId === workspaceId)
          const parents = new Set(runs.map((r) => r.parentId))
          setList(runs.filter((r) => !parents.has(r.id)))
        }
      })
      .catch((reason) => {
        if (!closed) {
          setOpen(false)
          setError(actionError(t, reason))
        }
      })
    return () => {
      closed = true
    }
  }, [open, api, workspaceId, setError, t])
  return (
    <Popover
      open={open}
      onOpenChange={(value) => {
        setOpen(value)
        setList(undefined)
      }}
    >
      <PopoverTrigger asChild>
        <Button variant="ghost" size="toolbar" disabled={chat.locked}>
          <History />
          {t('orcaCjk.history', 'History')}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        tone="security"
        className="w-96 max-w-[calc(100vw-2rem)]"
        wheelScroll
      >
        <Command label={t('orcaCjk.history', 'History')}>
          <CommandInput
            placeholder={t('orcaCjk.searchChats', 'Search recent chats in this workspace')}
          />
          <CommandList>
            {!list ? (
              <LoadingSpinner className="m-3 size-4" />
            ) : (
              <CommandEmpty>
                {t('orcaCjk.noChats', 'No matching conversations in this workspace.')}
              </CommandEmpty>
            )}
            {list?.map((run) => {
              const date = new Date(run.createdAt).toLocaleString(locale)
              return (
                <CommandItem
                  key={run.id}
                  value={run.id}
                  keywords={[run.preview, date]}
                  selection="palette"
                  onSelect={() => {
                    setOpen(false)
                    void chat.openHistory(run.id)
                  }}
                >
                  <div className="min-w-0 space-y-1">
                    <p className="truncate">
                      {run.preview || t('orcaCjk.singleTurn', 'Single turn')}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {date} · {runLabels(t)[run.status]}
                    </p>
                  </div>
                </CommandItem>
              )
            })}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

function ModelList({ chat }: { chat: Chat }): React.JSX.Element | null {
  const t = useTranslate()
  const { key, profile, setChoice, setModelsOpen } = chat
  const [query, setQuery] = useState('')
  if (!key || !profile) {
    return null
  }
  const keyId = key.id
  const needle = query.trim()
  const ids = key.models?.map((m) => m.id) ?? []
  const filtered = ids.filter((id) => id.toLowerCase().includes(needle.toLowerCase()))
  function choose(model: string) {
    setChoice({ keyId, model })
    setModelsOpen(false)
    chat.setError('')
  }
  return (
    <>
      <div className="flex items-center gap-2 p-2 text-xs">
        {profile.keys.length > 1 && (
          <Choice
            label={t('orcaCjk.selectKey', 'Select a key')}
            choices={Object.fromEntries(profile.keys.map((k) => [k.id, k.name]))}
            value={key.id}
            onChange={(keyId) => {
              setQuery('')
              setChoice({ keyId, model: '' })
            }}
          />
        )}
        <span className="min-w-0 wrap-anywhere text-muted-foreground">{key.baseUrl}</span>
      </div>
      <Command label={t('orcaCjk.model', 'Model ID')} shouldFilter={false}>
        <CommandInput
          variant="menu"
          maxLength={256}
          value={query}
          onValueChange={setQuery}
          placeholder={t('orcaCjk.selectOrEnter', 'Select or enter a model ID')}
        />
        <CommandList className="max-h-56">
          <CommandEmpty>{t('orcaCjk.enterModel', 'Enter a model ID')}</CommandEmpty>
          {filtered.map((id) => (
            <CommandItem key={id} value={id} selection="palette" onSelect={() => choose(id)}>
              <span className="mr-auto wrap-anywhere">{id}</span>
              {id === chat.model && <Check />}
            </CommandItem>
          ))}
          {needle && !ids.includes(needle) && (
            <CommandItem
              value={needle}
              selection="palette"
              className="wrap-anywhere"
              onSelect={() => choose(needle)}
            >
              {t('orcaCjk.useModel', 'Use {{model}}', { model: needle })}
            </CommandItem>
          )}
        </CommandList>
      </Command>
    </>
  )
}

export function ChatModels({ chat }: { chat: Chat }): React.JSX.Element {
  const t = useTranslate()
  const { profile, connecting, key, setModelsOpen } = chat
  return (
    <Popover open={chat.modelsOpen} onOpenChange={setModelsOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="toolbar"
          className="min-w-0 max-w-full shrink"
          disabled={chat.locked || !profile}
        >
          {!key && <KeyRound />}
          <span className="truncate">
            {key
              ? chat.model || t('orcaCjk.pickModel', 'Choose model')
              : t('orcaCjk.connectModel', 'Connect a model')}
          </span>
          <ChevronDown className="size-3.5" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        tone="security"
        side="top"
        align="start"
        wheelScroll
        className="w-96 max-w-[calc(100vw-2rem)]"
      >
        <div className="scrollbar-sleek max-h-[var(--radix-popover-content-available-height)] overflow-y-auto">
          {profile && (!key || connecting) ? (
            <div className="p-3">
              <Connection
                api={chat.api}
                profile={profile}
                busy={connecting}
                locked={chat.running}
                onBusy={chat.setConnecting}
                onProfile={chat.setProfile}
                onModels={(id, models) =>
                  chat.setProfile(
                    (prev) =>
                      prev && {
                        ...prev,
                        keys: prev.keys.map((k) => (k.id === id ? { ...k, models } : k))
                      }
                  )
                }
              />
            </div>
          ) : (
            <ModelList chat={chat} />
          )}
          <div className="border-t p-1">
            <Button
              variant="ghost"
              size="toolbar"
              disabled={connecting}
              onClick={() => {
                setModelsOpen(false)
                openCjk()
              }}
            >
              <SlidersHorizontal />
              {t('orcaCjk.title', 'Models & Skills')}
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}
