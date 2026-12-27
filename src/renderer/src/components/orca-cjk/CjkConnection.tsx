import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { useRef, useState } from 'react'
import { KeyRound, Plus } from 'lucide-react'
import type { CjkProfile, OrcaCjkApi } from '#shared/orca-cjk'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { stripIpcInvokeWrapper } from '@/runtime/errors/ipc-invoke-wrapper'
import { useTranslate } from '@/i18n/use-translate'

type ConnectionProps = {
  api: OrcaCjkApi
  profile: CjkProfile
  editing: boolean
  onEdit: (editing: boolean) => void
  onProfile: (profile: CjkProfile) => void
  models: Record<string, string[]>
  onModels: (keyId: string, models: string[]) => void
  busy: boolean
  onBusy: (busy: boolean) => void
}

function useGatewayConnection({
  api,
  profile,
  onEdit,
  onProfile,
  onModels,
  onBusy
}: ConnectionProps) {
  const t = useTranslate()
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
        onModels(keyId, [])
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
        const ids = await api.models(keyId)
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
  const { profile, editing, onEdit, models, busy } = props
  const {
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
    <section className="space-y-2 border-b pb-4">
      {hasKeys && (
        <>
          <div className="flex items-center gap-2">
            <KeyRound className="size-4 shrink-0 text-muted-foreground" />
            <p className="mr-auto wrap-anywhere text-sm font-medium">{profile.baseUrl}</p>
            {!editing && (
              <Button
                variant="outline"
                size="toolbar"
                disabled={busy || profile.keys.length >= 12}
                onClick={() => {
                  setIssue('')
                  onEdit(true)
                }}
              >
                <Plus />
                {t('orcaCjk.addKey', 'Add key')}
              </Button>
            )}
          </div>
          {profile.keys.map((k) => (
            <div key={k.id} className="flex flex-wrap items-center gap-x-2 text-xs">
              <span className="min-w-0 truncate font-medium">{k.name}</span>
              <span className="mr-auto text-muted-foreground">
                {k.keyStorage === 'encrypted'
                  ? t('orcaCjk.encrypted', 'Encrypted on this device')
                  : t('orcaCjk.session', 'This session only')}
                {!!models[k.id]?.length &&
                  t('orcaCjk.modelCount', ' · Models available: {{size}}', {
                    size: models[k.id].length
                  })}
              </span>
              <Button
                variant="ghost"
                size="xs"
                disabled={busy || editing}
                onClick={() => void update('refresh', k.id)}
              >
                {t('orcaCjk.reloadModels', 'Load models')}
              </Button>
              <Button
                variant="ghost"
                size="xs"
                disabled={busy || editing}
                onClick={() => void update('disconnect', k.id)}
              >
                {t('orcaCjk.clearKey', 'Remove key')}
              </Button>
            </div>
          ))}
        </>
      )}
      {editing && (
        <>
          {!hasKeys && (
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
          )}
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
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() =>
                void update('connect', defaultKey ? createNonSecureContextUuid() : 'default')
              }
            >
              {t('orcaCjk.connect', 'Connect and load models')}
            </Button>
          </div>
        </>
      )}
      {busy && (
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
