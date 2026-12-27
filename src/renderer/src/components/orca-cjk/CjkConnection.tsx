import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { useRef, useState } from 'react'
import { ChevronRight, KeyRound, Plus, ChartNoAxesColumn, Waves } from 'lucide-react'
import type { CjkProfile, ModelInfo, OrcaCjkApi } from '#shared/orca-cjk'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { stripIpcInvokeWrapper } from '@/runtime/errors/ipc-invoke-wrapper'
import { useTranslate } from '@/i18n/use-translate'
import { Confirm } from './CjkControls'

type ConnectionProps = {
  api: OrcaCjkApi
  profile: CjkProfile
  onProfile: (profile: CjkProfile) => void
  onModels: (keyId: string, models: ModelInfo[]) => void
  locked: boolean
  busy: boolean
  onBusy: (busy: boolean) => void
}

function useGatewayConnection({ api, profile, onProfile, onModels, onBusy }: ConnectionProps) {
  const t = useTranslate()
  const [editing, onEdit] = useState(!profile.keys.length)
  const key = useRef<HTMLInputElement>(null)
  const [url, setUrl] = useState(profile.baseUrl)
  const [name, setName] = useState('')
  const [remember, setRemember] = useState(false)
  const [issue, setIssue] = useState('')
  const hasKeys = profile.keys.length > 0
  const defaultKey = profile.keys.some((k) => k.id === 'default')
  const newName =
    name.trim() ||
    (defaultKey
      ? t('orcaCjk.numberedKey', 'Key {{index}}', { index: profile.keys.length + 1 })
      : t('orcaCjk.defaultKey', 'Default key'))

  async function update(
    action: 'connect' | 'refresh' | 'disconnect',
    keyId: string
  ): Promise<void> {
    setIssue('')
    onBusy(true)
    await applyUpdate(action, keyId).finally(() => onBusy(false))
  }

  async function applyUpdate(
    action: 'connect' | 'refresh' | 'disconnect',
    keyId: string
  ): Promise<void> {
    try {
      if (action === 'disconnect') {
        const next = await api.disconnect(keyId)
        onProfile(next)
        onEdit(!next.keys.length)
        return
      }
      if (action === 'connect') {
        const apiKey = key.current?.value.trim() ?? ''
        if (!url.trim() || !apiKey) {
          setIssue(t('orcaCjk.missingKey', 'Enter the gateway address and API key.'))
          return
        }
        if (profile.keys.some((k) => k.name === newName)) {
          setIssue(t('orcaCjk.duplicateKey', 'Choose a unique key name.'))
          return
        }
        const next = await api.connect({ baseUrl: url.trim(), apiKey }, remember, keyId, newName)
        if (key.current) {
          key.current.value = ''
        }
        setUrl(next.baseUrl)
        setName('')
        onProfile(next)
        onEdit(false)
      }
      try {
        const ids = await api.models(keyId, true)
        onModels(keyId, ids)
        if (!ids.length) {
          setIssue(
            t(
              'orcaCjk.emptyModels',
              'The gateway returned an empty list. Enter a model ID manually.'
            )
          )
        }
      } catch (error) {
        setIssue(
          `${stripIpcInvokeWrapper(error, t('orcaCjk.modelLoadError', 'Could not load models.'))} ${t('orcaCjk.manual', 'Check the connection or enter a model ID manually.')}`
        )
      }
    } catch (error) {
      setIssue(
        stripIpcInvokeWrapper(
          error,
          t('orcaCjk.connectionError', 'Could not update the connection.')
        )
      )
    }
  }

  return {
    editing,
    onEdit,
    key,
    url,
    setUrl,
    name,
    setName,
    remember,
    setRemember,
    issue,
    setIssue,
    hasKeys,
    defaultKey,
    newName,
    update
  }
}

export function Connection(props: ConnectionProps): React.JSX.Element {
  const t = useTranslate()
  const { profile, locked } = props
  const busy = props.busy || locked
  const [now] = useState(() => Date.now())
  const [remove, setRemove] = useState<CjkProfile['keys'][number]>()
  const {
    editing,
    onEdit,
    key,
    url,
    setUrl,
    name,
    setName,
    remember,
    setRemember,
    issue,
    setIssue,
    hasKeys,
    defaultKey,
    newName,
    update
  } = useGatewayConnection(props)
  return (
    <section className="space-y-4">
      {hasKeys && (
        <>
          <div className="flex items-center gap-2">
            <KeyRound className="size-4 shrink-0 text-muted-foreground" />
            <p className="mr-auto wrap-anywhere text-sm font-medium">
              {t('orcaCjk.connections', 'Connections')}
            </p>
            {!editing && (
              <Button
                variant="outline"
                size="toolbar"
                disabled={busy || profile.keys.length >= 12}
                onClick={() => {
                  setIssue('')
                  setUrl('')
                  setRemember(false)
                  onEdit(true)
                }}
              >
                <Plus />
                {t('orcaCjk.addKey', 'Add key')}
              </Button>
            )}
          </div>
          {profile.keys.map((k) => (
            <div key={k.id} className="rounded-lg border px-3 py-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="wrap-anywhere text-sm font-medium">{k.name}</span>
                <span className="mr-auto text-muted-foreground">
                  {k.keyStorage === 'encrypted'
                    ? t('orcaCjk.encrypted', 'Encrypted on this device')
                    : t('orcaCjk.session', 'This session only')}
                </span>
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={busy || editing}
                  onClick={() => void update('refresh', k.id)}
                >
                  {t('orcaCjk.reloadModels', 'Refresh models')}
                </Button>
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={busy || editing}
                  onClick={() => setRemove(k)}
                >
                  {t('orcaCjk.clearKey', 'Remove key')}
                </Button>
              </div>
              <p className="select-text wrap-anywhere font-mono">{k.baseUrl}</p>
              {!!k.models?.length && (
                <details className="group mt-2">
                  <summary className="flex cursor-pointer list-none items-center gap-1 text-muted-foreground">
                    <ChevronRight className="size-3.5 group-open:rotate-90" />
                    {t('orcaCjk.cache', '{{total}} cached models · {{date}}', {
                      total: k.models.length,
                      date: new Date(k.models[0].seenAt).toLocaleString()
                    })}
                    {now - k.models[0].seenAt >= 86_400_000 &&
                      t('orcaCjk.stale', 'Over 24 hours old. Refresh to update.')}
                  </summary>
                  <div className="scrollbar-sleek mt-2 max-h-56 divide-y overflow-auto">
                    {k.models.map((m) => (
                      <div className="flex flex-wrap items-center gap-2 py-2" key={m.id}>
                        <span className="mr-auto font-mono select-text wrap-anywhere">{m.id}</span>
                        {m.capabilities?.usage !== undefined && (
                          <span className="flex items-center gap-1">
                            <ChartNoAxesColumn className="size-3.5" />
                            {m.capabilities.usage
                              ? t('orcaCjk.hasUsage', 'Usage reported')
                              : t('orcaCjk.noUsage', 'No usage reported')}
                          </span>
                        )}
                        {m.capabilities?.stream === false && (
                          <span>{t('orcaCjk.streamUnavailable', 'No stream observed')}</span>
                        )}
                        {m.capabilities?.stream && (
                          <span className="flex items-center gap-1">
                            <Waves className="size-3.5" />
                            {t('orcaCjk.streamObserved', 'Streaming observed')}
                          </span>
                        )}
                        {m.capabilities?.finishReason && (
                          <span className="wrap-anywhere text-muted-foreground">
                            {t('orcaCjk.finish', 'Finish · {{reason}}', {
                              reason: m.capabilities.finishReason
                            })}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                </details>
              )}
            </div>
          ))}
        </>
      )}
      {editing && (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (!busy) {
              void update('connect', defaultKey ? createNonSecureContextUuid() : 'default')
            }
          }}
        >
          <div className="space-y-2">
            <Label htmlFor="cjk-url">
              {t('orcaCjk.baseUrl', 'OpenAI-compatible gateway · Base URL')}
            </Label>
            <Input
              id="cjk-url"
              value={url}
              placeholder={t('orcaCjk.gatewayExample', 'e.g. {{url}}', {
                url: 'https://api.example.com/v1'
              })}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setUrl(e.target.value)}
              disabled={busy}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-[2fr_3fr]">
            <div className="space-y-2">
              <Label htmlFor="cjk-name">{t('orcaCjk.keyName', 'Key name')}</Label>
              <Input
                id="cjk-name"
                value={name}
                placeholder={newName}
                autoComplete="off"
                maxLength={60}
                onChange={(e) => setName(e.target.value)}
                disabled={busy}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="cjk-key">{t('orcaCjk.apiKey', 'API key')}</Label>
              <Input
                ref={key}
                id="cjk-key"
                type="password"
                autoComplete="new-password"
                placeholder={t('orcaCjk.keyPlaceholder', 'Enter the API key for this gateway')}
                disabled={busy}
              />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Label variant="dialog-muted" className="mr-auto">
              <Checkbox
                checked={remember}
                onCheckedChange={(value) => setRemember(value === true)}
                disabled={busy}
              />
              {t('orcaCjk.remember', 'Encrypt and save the key on this device')}
            </Label>
            {hasKeys && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => {
                  setName('')
                  setIssue('')
                  onEdit(false)
                }}
              >
                {t('orcaCjk.cancel', 'Cancel')}
              </Button>
            )}
            <Button type="submit" size="sm" disabled={busy}>
              {t('orcaCjk.connect', 'Connect and load models')}
            </Button>
          </div>
        </form>
      )}
      {remove && (
        <Confirm
          destructive
          title={remove.name}
          description={t(
            'orcaCjk.disconnectConfirm',
            'Remove this key from the device? Members using it will need a new connection.'
          )}
          label={t('orcaCjk.clearKey', 'Remove key')}
          onClose={() => setRemove(undefined)}
          onConfirm={() => update('disconnect', remove.id)}
        />
      )}
      {locked && (
        <p role="status" className="text-muted-foreground text-xs">
          {t('orcaCjk.locked', 'Connections are read-only during a run.')}
        </p>
      )}
      {props.busy && (
        <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
          <LoadingSpinner className="size-3.5" />
          {t('orcaCjk.updating', 'Updating connection…')}
        </p>
      )}
      {issue && (
        <p role="alert" className="text-xs text-destructive wrap-anywhere">
          {issue}
        </p>
      )}
    </section>
  )
}
