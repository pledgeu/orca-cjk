import { useState } from 'react'
import { Download } from 'lucide-react'
import { toast } from 'sonner'
import type { CjkConfig, CjkSkill, OrcaCjkApi } from '#shared/orca-cjk'
import { normalizeSkill } from '#shared/orca-cjk-skills'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { actionError } from './CjkControls'

async function exportSkill(skill: CjkSkill, include: boolean) {
  const content = normalizeSkill(skill.content)
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content))
  const digest = Array.from(new Uint8Array(hash), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('')
  return {
    id: skill.id,
    name: skill.name,
    source: skill.source,
    digest,
    content: include ? content : undefined
  }
}

export function Template({
  api,
  config
}: {
  api: OrcaCjkApi
  config: CjkConfig
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [include, setInclude] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function save(): Promise<void> {
    setBusy(true)
    try {
      const skills = await Promise.all(config.skills.map((s) => exportSkill(s, include)))
      const data = JSON.stringify({ version: 2, config: { ...config, skills } }, null, 2)
      if (await api.saveExport('orca-cjk-template.json', data)) {
        toast.success(t('orcaCjk.exported', 'Export saved'))
        setOpen(false)
      }
    } catch (reason) {
      setError(actionError(t, reason))
    }
    setBusy(false)
  }
  return (
    <Popover
      open={open}
      onOpenChange={(value) => {
        setOpen(value)
        setInclude(false)
        setError('')
      }}
    >
      <PopoverTrigger asChild>
        <Button variant="ghost" size="xs">
          <Download />
          {t('orcaCjk.template', 'Export template')}
        </Button>
      </PopoverTrigger>
      <PopoverContent tone="security" align="end" className="max-w-[calc(100vw-2rem)]">
        <div className="space-y-3 p-3">
          <p className="text-xs text-muted-foreground">
            {t(
              'orcaCjk.templateNote',
              'The JSON includes roles, model settings and skill digests. Check for sensitive content before sharing.'
            )}
          </p>
          <Label variant="dialog">
            <Checkbox
              checked={include}
              onCheckedChange={(value) => setInclude(value === true)}
              disabled={busy}
            />
            {t('orcaCjk.includeSkills', 'Include full skill text')}
          </Label>
          {error && (
            <p className="text-xs text-destructive" role="alert">
              {error}
            </p>
          )}
          <Button size="sm" disabled={busy} onClick={() => void save()}>
            {t('orcaCjk.export', 'Export')}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
