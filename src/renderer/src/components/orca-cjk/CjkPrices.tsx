import { useMemo, useState } from 'react'
import { ChevronRight, Plus } from 'lucide-react'
import { estimateCjk } from '#shared/orca-cjk-cost'
import type { CjkConfig, CjkProfile, OrcaCjkApi, PriceEntry } from '#shared/orca-cjk'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { actionError, Choice, Confirm } from './CjkControls'
import { stageLabels } from './cjk-run-labels'
import { ModelPicker } from './CjkModelPicker'

export function costText(
  t: Translate,
  entry: { costEstimate?: number; currency?: string }
): string {
  return entry.costEstimate === undefined || !entry.currency
    ? t('orcaCjk.unknownCost', 'Cost unknown')
    : t('orcaCjk.estimateCost', 'Est. {{amount}} {{currency}}', {
        amount: Number(entry.costEstimate.toPrecision(5)).toString(),
        currency: entry.currency
      })
}

export function Estimate({
  profile,
  config,
  prompt,
  prices
}: {
  profile: CjkProfile
  config: CjkConfig
  prompt: string
  prices: PriceEntry[]
}): React.JSX.Element {
  const t = useTranslate()
  const plan = useMemo(() => estimateCjk(config, prompt, prices), [config, prompt, prices])
  const stages = stageLabels(t)
  return (
    <div className="space-y-2 text-xs">
      <details className="group">
        <summary className="flex cursor-pointer list-none flex-wrap items-center gap-1">
          <ChevronRight className="size-3.5 group-open:rotate-90" />
          {t('orcaCjk.estimateTokens', 'Estimated tokens · {{input}} in · {{output}} out', {
            input: plan.input,
            output: plan.output
          })}{' '}
          · {costText(t, plan)}
        </summary>
        <p className="my-2 text-muted-foreground">
          {t(
            'orcaCjk.estimateAssumptions',
            'Forecasts assume 1,200 output tokens per draft or final answer and 500 per reviewed draft. Actual usage can vary. No token limits apply here.'
          )}
        </p>
        {plan.steps.map((step) => (
          <div key={step.id} className="flex flex-wrap items-center gap-2 border-t py-1.5">
            <span>{stages[step.stage]}</span>
            <span className="mr-auto wrap-anywhere font-mono">
              {profile.keys.find((k) => k.id === step.keyId)?.name} · {step.model}
            </span>
            <span>
              {t('orcaCjk.usage', 'Input {{input}} · Output {{output}} tokens', {
                input: step.input,
                output: step.output
              })}
            </span>
            <span>{costText(t, step)}</span>
          </div>
        ))}
      </details>
    </div>
  )
}

export function Prices({
  profile,
  api,
  prices,
  onChange,
  onConnect
}: {
  profile: CjkProfile
  api: OrcaCjkApi
  prices: PriceEntry[]
  onChange: (prices: PriceEntry[]) => void
  onConnect: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [draft, setDraft] = useState<Partial<PriceEntry>>()
  const [remove, setRemove] = useState<PriceEntry>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const key = profile.keys.find((k) => k.id === draft?.keyId)
  async function save(): Promise<void> {
    if (
      !key ||
      !draft?.model?.trim() ||
      draft.inputPerMillion === undefined ||
      draft.outputPerMillion === undefined ||
      !draft.currency
    ) {
      setError(
        t('orcaCjk.incompletePrice', 'Choose a key and enter a model ID, currency and both rates.')
      )
      return
    }
    setBusy(true)
    setError('')
    try {
      await api.savePrice({
        keyId: key.id,
        model: draft.model.trim(),
        currency: draft.currency.toUpperCase(),
        inputPerMillion: draft.inputPerMillion,
        outputPerMillion: draft.outputPerMillion,
        cachedInputPerMillion: draft.cachedInputPerMillion
      })
      onChange(await api.prices())
      setDraft(undefined)
    } catch (reason) {
      setError(actionError(t, reason))
    }
    setBusy(false)
  }
  function rate(
    label: string,
    field: 'inputPerMillion' | 'outputPerMillion' | 'cachedInputPerMillion'
  ) {
    return (
      <Label variant="dialog" className="flex-col items-start">
        {label}
        <Input
          type="number"
          min={0}
          step="any"
          required={field !== 'cachedInputPerMillion'}
          value={draft?.[field] ?? ''}
          onChange={(e) =>
            setDraft({ ...draft, [field]: e.target.value ? Number(e.target.value) : undefined })
          }
        />
      </Label>
    )
  }
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <p className="mr-auto text-sm">
          {t('orcaCjk.priceInfo', 'Rates per million tokens, by key and model')}
        </p>
        {profile.keys.length ? (
          <Button
            size="sm"
            disabled={!!draft}
            onClick={() => setDraft({ keyId: profile.keys[0].id, currency: 'USD' })}
          >
            <Plus />
            {t('orcaCjk.addPrice', 'Add rate')}
          </Button>
        ) : (
          <Button variant="outline" size="sm" onClick={onConnect}>
            {t('orcaCjk.addKey', 'Add key')}
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        {t(
          'orcaCjk.priceHelp',
          'Saving replaces the rate for this key and model. Past runs keep their rates. Totals require usage and rates in one currency.'
        )}
      </p>
      {draft && (
        <form
          className="space-y-3 rounded-lg border p-3"
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          <div className="grid items-end gap-3 sm:grid-cols-[1fr_2fr_1fr]">
            <Choice
              value={draft.keyId ?? ''}
              label={t('orcaCjk.selectKey', 'Select a key')}
              choices={Object.fromEntries(profile.keys.map((k) => [k.id, k.name]))}
              onChange={(keyId) => setDraft({ ...draft, keyId, model: '' })}
            />
            <ModelPicker
              value={draft.model ?? ''}
              models={key?.models?.map((m) => m.id) ?? []}
              onChange={(model) => setDraft({ ...draft, model })}
              label={t('orcaCjk.prices', 'Rates')}
              missing={!!error && !draft.model?.trim()}
            />
            <Label variant="dialog" className="flex-col items-start">
              {t('orcaCjk.currency', 'Currency')}
              <Input
                maxLength={3}
                pattern="[A-Za-z]{3}"
                required
                value={draft.currency ?? ''}
                onChange={(e) => setDraft({ ...draft, currency: e.target.value.toUpperCase() })}
              />
            </Label>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            {rate(t('orcaCjk.inputRate', 'Input'), 'inputPerMillion')}
            {rate(t('orcaCjk.outputRate', 'Output'), 'outputPerMillion')}
            {rate(t('orcaCjk.cacheRate', 'Cached input (optional)'), 'cachedInputPerMillion')}
          </div>
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => {
                setDraft(undefined)
                setError('')
              }}
            >
              {t('orcaCjk.cancel', 'Cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={busy}>
              {t('orcaCjk.saveRate', 'Save rate')}
            </Button>
          </div>
        </form>
      )}
      <RateList
        prices={prices}
        profile={profile}
        disabled={!!draft}
        onEdit={setDraft}
        onRemove={setRemove}
      />
      {remove && (
        <Confirm
          destructive
          title={remove.model}
          description={t('orcaCjk.deleteRate', 'Delete this rate for future runs?')}
          label={t('orcaCjk.delete', 'Delete')}
          onClose={() => setRemove(undefined)}
          onConfirm={async () => {
            await api.deletePrice(remove.keyId, remove.model)
            onChange(prices.filter((p) => p !== remove))
          }}
        />
      )}
    </div>
  )
}

function RateList({
  prices,
  profile,
  disabled,
  onEdit,
  onRemove
}: {
  prices: PriceEntry[]
  profile: CjkProfile
  disabled: boolean
  onEdit: (price: PriceEntry) => void
  onRemove: (price: PriceEntry) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="divide-y">
      {prices.map((price) => {
        const k = profile.keys.find((item) => item.id === price.keyId)
        return (
          <div
            key={JSON.stringify([price.keyId, price.model])}
            className="flex flex-wrap items-center gap-2 py-3"
          >
            <div className="mr-auto space-y-1 text-xs">
              <p className="wrap-anywhere text-sm">
                {k?.name ?? t('orcaCjk.removedKey', 'Disconnected')} ·{' '}
                <span className="font-mono">{price.model}</span>
              </p>
              <p className="text-muted-foreground">
                {price.currency} ·{' '}
                {t(
                  'orcaCjk.rateSummary',
                  'Input {{input}} · Output {{output}} · Cached {{cached}}',
                  {
                    input: price.inputPerMillion,
                    output: price.outputPerMillion,
                    cached: price.cachedInputPerMillion ?? price.inputPerMillion
                  }
                )}
              </p>
            </div>
            <Button
              size="xs"
              variant="ghost"
              disabled={disabled || !k}
              onClick={() => onEdit(price)}
            >
              {t('orcaCjk.edit', 'Edit')}
            </Button>
            <Button
              size="xs"
              variant="ghost-destructive"
              disabled={disabled}
              onClick={() => onRemove(price)}
            >
              {t('orcaCjk.delete', 'Delete')}
            </Button>
          </div>
        )
      })}
    </div>
  )
}
