import { useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel } from '@/components/ui/dialog-parts'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { stripIpcInvokeWrapper } from '@/runtime/errors/ipc-invoke-wrapper'

export function actionError(t: Translate, error: unknown): string {
  return stripIpcInvokeWrapper(
    error,
    t('orcaCjk.actionError', 'The operation failed. Check your local settings.')
  )
}

export function Choice({
  label,
  value,
  choices,
  onChange,
  disabled
}: {
  label: string
  value: string
  choices: Record<string, string>
  onChange: (id: string) => void
  disabled?: boolean
}): React.JSX.Element {
  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger size="sm" density="compact" aria-label={label} className="min-w-0 max-w-full">
        <SelectValue placeholder={label} />
      </SelectTrigger>
      <SelectContent>
        {Object.entries(choices).map(([id, name]) => (
          <SelectItem key={id} value={id}>
            {name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

export function Confirm({
  title,
  description,
  label,
  destructive,
  onConfirm,
  onClose
}: {
  title: string
  description: string
  label: string
  destructive?: boolean
  onConfirm: () => Promise<void>
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function confirm(): Promise<void> {
    setBusy(true)
    try {
      await onConfirm()
      onClose()
    } catch (err) {
      setError(actionError(t, err))
      setBusy(false)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) {
          onClose()
        }
      }}
    >
      <DialogContent size="confirm" surface="security" initialFocus="cancel" busy={busy} scrollable>
        <DialogTitle className="wrap-anywhere">{title}</DialogTitle>
        <DialogDescription className="whitespace-pre-line wrap-anywhere">
          {description}
        </DialogDescription>
        {error && (
          <p role="alert" className="wrap-anywhere text-xs text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <DialogCancel variant="ghost">{t('orcaCjk.cancel', 'Cancel')}</DialogCancel>
          <Button
            size="sm"
            variant={destructive ? 'destructive' : 'default'}
            disabled={busy}
            onClick={() => void confirm()}
          >
            {busy && <LoadingSpinner />}
            {label}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
