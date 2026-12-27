import { ChevronRight } from 'lucide-react'
import type { CjkConfig } from '#shared/orca-cjk'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'

export function Limits({
  config,
  onChange
}: {
  config: CjkConfig
  onChange: (config: CjkConfig) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <details className="group text-xs">
      <summary className="flex cursor-pointer list-none items-center gap-1 text-muted-foreground">
        <ChevronRight className="size-3.5 group-open:rotate-90" />
        {t('orcaCjk.limits', 'Concurrency {{concurrency}} · Up to {{calls}} requests per run', {
          concurrency: config.concurrency,
          calls: config.maxCalls
        })}
      </summary>
      <div className="mt-3 flex flex-wrap items-center gap-4">
        <Label variant="dialog">
          {t('orcaCjk.concurrency', 'Concurrency')}
          <Input
            className="w-20"
            type="number"
            min={1}
            max={12}
            value={config.concurrency || ''}
            onChange={(e) => onChange({ ...config, concurrency: Number(e.target.value) })}
          />
        </Label>
        <Label variant="dialog">
          {t('orcaCjk.callsLimit', 'Request limit')}
          <Input
            className="w-20"
            type="number"
            min={1}
            max={25}
            value={config.maxCalls || ''}
            onChange={(e) => onChange({ ...config, maxCalls: Number(e.target.value) })}
          />
        </Label>
      </div>
    </details>
  )
}
