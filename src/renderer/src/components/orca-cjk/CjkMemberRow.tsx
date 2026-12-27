// @protected-copy scope=file
import { X } from 'lucide-react'
import type { CjkConfig, CjkMember, CjkProfile, CjkSkill } from '#shared/orca-cjk'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { ModelPicker } from './CjkModelPicker'
import { SkillPicker } from './CjkSkillPicker'

export type TeamProps = {
  config: CjkConfig
  keys: CjkProfile['keys']
  models: Record<string, string[]>
  library: CjkSkill[]
  onManage: () => void
  onChange: (next: CjkConfig) => void
  attempted: boolean
}

export function MemberRow({
  config,
  keys,
  models,
  library,
  onManage,
  onChange,
  attempted,
  person,
  index,
  required
}: TeamProps & { person: CjkMember; index: number; required: string[] }): React.JSX.Element {
  const { editor, members, skills } = config
  const single = config.mode === 'single'
  const t = useTranslate()
  const removeLabel = t('orcaCjk.removeMember', 'Remove member')
  function removeSkill(id: string): void {
    const detach = (m: CjkMember) => ({ ...m, skillIds: m.skillIds.filter((i) => i !== id) })
    onChange({
      ...config,
      skills: skills.filter((s) => s.id !== id),
      members: members.map(detach),
      editor: detach(editor)
    })
  }

  const isEditor = person.id === editor.id
  const label = isEditor
    ? t('orcaCjk.editor', 'Editor')
    : t('orcaCjk.member', 'Member {{index}}', { index: index + 1 })
  const keyId = person.keyId ?? 'default'
  const hasKey = keys.some((k) => k.id === keyId)
  function patch(fields: Partial<CjkMember>, updatedSkills = skills): void {
    const updated = { ...person, ...fields }
    onChange({
      ...config,
      skills: updatedSkills,
      ...(isEditor
        ? { editor: updated }
        : { members: members.map((m) => (m.id === person.id ? updated : m)) })
    })
  }
  function saveSkill(skill: CjkSkill): void {
    if (skills.some((s) => s.id === skill.id)) {
      patch(
        {},
        skills.map((s) => (s.id === skill.id ? skill : s))
      )
    } else {
      patch({ skillIds: [...person.skillIds, skill.id] }, [...skills, skill])
    }
  }
  return (
    <div className="grid min-w-0 grid-cols-[1fr_1fr] items-center gap-2 max-md:rounded-md max-md:border max-md:p-3 md:grid-cols-[4.25rem_1fr_1fr_1.65fr_1.1fr_3.5rem_1.5rem]">
      <div className="text-xs font-medium max-md:col-span-2">{label}</div>
      <Input
        className="h-8"
        value={person.role}
        aria-label={t('orcaCjk.roleLabel', '{{label}} role', { label })}
        maxLength={2000}
        placeholder={t('orcaCjk.role', 'Role or assignment')}
        onChange={(e) => patch({ role: e.target.value })}
      />
      <Select
        value={hasKey ? keyId : ''}
        onValueChange={(id) => {
          if (id !== keyId) {
            patch({ keyId: id, model: '' })
          }
        }}
        disabled={!keys.length}
      >
        <SelectTrigger
          className="w-full min-w-0"
          size="sm"
          density="compact"
          aria-label={t('orcaCjk.keyLabel', '{{label}} key', { label })}
          aria-invalid={keys.length > 0 && !hasKey}
        >
          <SelectValue placeholder={t('orcaCjk.selectKey', 'Select a key')} />
        </SelectTrigger>
        <SelectContent>
          {keys.map((k) => (
            <SelectItem key={k.id} value={k.id}>
              {k.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <ModelPicker
        label={label}
        models={models[keyId] ?? []}
        value={person.model}
        onChange={(model) => patch({ model })}
        missing={attempted && !person.model.trim()}
      />
      <SkillPicker
        label={label}
        skills={skills}
        library={library}
        onManage={onManage}
        selected={person.skillIds}
        onChange={(skillIds) => patch({ skillIds })}
        onSave={saveSkill}
        onDelete={removeSkill}
      />
      {!isEditor && !single && (
        <Label variant="dialog" className="md:justify-center">
          <Checkbox
            checked={required.includes(person.id)}
            aria-label={t('orcaCjk.isRequired', 'Require {{label}}', { label })}
            onCheckedChange={(checked) =>
              onChange({
                ...config,
                requiredMembers: checked
                  ? [...required, person.id]
                  : required.filter((id) => id !== person.id)
              })
            }
          />
          <span className="md:hidden">{t('orcaCjk.required', 'Required')}</span>
        </Label>
      )}
      {!isEditor && !single && members.length > 2 && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={`${removeLabel} ${index + 1}`}
              onClick={() =>
                onChange({
                  ...config,
                  members: members.filter((m) => m.id !== person.id),
                  requiredMembers: config.requiredMembers?.filter((id) => id !== person.id),
                  reviewersPerDraft: Math.min(config.reviewersPerDraft ?? 1, members.length - 2)
                })
              }
            >
              <X />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {removeLabel}
          </TooltipContent>
        </Tooltip>
      )}
      {person.model.trim() &&
        models[keyId]?.length > 0 &&
        !models[keyId].includes(person.model.trim()) && (
          <p className="col-span-full text-xs text-muted-foreground">
            {t(
              'orcaCjk.unlisted',
              'This model is missing from the cached list for this key. You can still send a request.'
            )}
          </p>
        )}
      {!isEditor &&
        person.model.trim() &&
        !single &&
        members.some((m) => m.id !== person.id && m.model.trim() === person.model.trim()) && (
          <p className="col-span-full text-xs text-muted-foreground">
            {t(
              'orcaCjk.sameModel',
              'Repeated sampling · Each member sends a separate request to this model.'
            )}
          </p>
        )}
    </div>
  )
}
