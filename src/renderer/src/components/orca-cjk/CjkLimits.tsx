import { ChevronRight } from 'lucide-react'
import type { CjkConfig } from '#shared/orca-cjk'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { Choice } from './CjkControls'
import { MIN_DOCUMENT_CALLS } from './CjkDocuments'
import { sensitivityLabels } from './cjk-run-labels'

export function Limits({
  config,
  workspace,
  onChange
}: {
  config: CjkConfig
  workspace: boolean
  onChange: (next: CjkConfig) => void
}): React.JSX.Element {
  const t = useTranslate()
  const sensitive = config.sensitivity === 'sensitive'
  function field(
    label: string,
    key: 'concurrency' | 'maxCalls' | 'timeoutMs' | 'maxWaitMs' | 'temperature' | 'seed',
    min: number,
    max: number
  ) {
    const seconds = key === 'timeoutMs' || key === 'maxWaitMs'
    const factor = seconds ? 1000 : 1
    const value =
      config[key] ?? (key === 'timeoutMs' ? 180000 : key === 'maxWaitMs' ? 30000 : undefined)
    const optional = key === 'seed' || key === 'temperature'
    return (
      <Label variant="dialog" className="flex-col items-start">
        {label}
        <Input
          type="number"
          value={value === undefined || Number.isNaN(value) ? '' : value / factor}
          min={min}
          max={max}
          step={key === 'temperature' ? 'any' : 1}
          required={!optional}
          placeholder={optional ? t('orcaCjk.gatewayDefault', 'Gateway default') : undefined}
          onChange={(e) =>
            onChange({
              ...config,
              [key]:
                Number.isNaN(e.target.valueAsNumber) && optional
                  ? undefined
                  : e.target.valueAsNumber * factor
            })
          }
        />
      </Label>
    )
  }
  return (
    <details className="group text-xs">
      <summary className="flex cursor-pointer list-none items-center gap-1 text-muted-foreground">
        <ChevronRight className="size-3.5 group-open:rotate-90" />
        {t('orcaCjk.advanced', 'Advanced')} ·{' '}
        {t('orcaCjk.limits', 'Concurrency {{concurrency}} · Up to {{calls}} requests per run', {
          concurrency: config.concurrency || '–',
          calls: config.maxCalls || '–'
        })}
      </summary>
      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
        {field(t('orcaCjk.concurrency', 'Concurrency'), 'concurrency', 1, 12)}
        {field(
          t('orcaCjk.callsLimit', 'Request limit'),
          'maxCalls',
          workspace ? MIN_DOCUMENT_CALLS : 1,
          145
        )}
        {field(t('orcaCjk.timeout', 'Timeout (seconds)'), 'timeoutMs', 1, 1800)}
        {field(t('orcaCjk.wait', 'Rate limit wait (seconds)'), 'maxWaitMs', 0, 300)}
        {field(t('orcaCjk.temperature', 'Temperature'), 'temperature', 0, 2)}
        {field(t('orcaCjk.seed', 'Seed'), 'seed', -2147483648, 2147483647)}
      </div>
      <div className="mt-3 flex flex-wrap gap-4">
        <Label variant="dialog">
          {t('orcaCjk.sensitivity', 'Data classification')}
          <Choice
            label={t('orcaCjk.sensitivity', 'Data classification')}
            choices={sensitivityLabels(t)}
            value={config.sensitivity ?? 'personal'}
            onChange={(sensitivity) => {
              if (
                sensitivity === 'sensitive' ||
                sensitivity === 'personal' ||
                sensitivity === 'public'
              ) {
                onChange({
                  ...config,
                  sensitivity,
                  saveBodies: sensitivity === 'sensitive' ? false : config.saveBodies
                })
              }
            }}
          />
        </Label>
        <Label variant="dialog">
          <Checkbox
            disabled={workspace}
            checked={!workspace && config.stream === true}
            onCheckedChange={(v) => onChange({ ...config, stream: v === true })}
          />
          {t('orcaCjk.stream', 'Stream replies')}
        </Label>
        <Label variant="dialog">
          <Checkbox
            disabled={sensitive}
            checked={!sensitive && config.saveBodies !== false}
            onCheckedChange={(v) => onChange({ ...config, saveBodies: v === true })}
          />
          {t('orcaCjk.saveBodies', 'Keep tasks and replies in local history')}
        </Label>
      </div>
      {sensitive && (
        <p role="status" className="mt-2 text-muted-foreground">
          {t(
            'orcaCjk.sensitiveNote',
            'Tasks and skills still go to the selected gateways. Sensitive runs skip automatic setup saving. You can still save the setup and library files explicitly.'
          )}
        </p>
      )}
      {(sensitive || config.saveBodies === false) && (
        <p className="mt-2 text-muted-foreground" role="status">
          {t(
            'orcaCjk.noBodies',
            'History and exports will contain metadata only. Copy any text you need from Results. Step retries need saved text.'
          )}
        </p>
      )}
    </details>
  )
}
