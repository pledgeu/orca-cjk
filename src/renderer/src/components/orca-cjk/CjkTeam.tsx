import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { Plus, X } from 'lucide-react'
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
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { Choice } from './CjkControls'
import { ModelPicker } from './CjkModelPicker'
import { SkillPicker } from './CjkSkillPicker'

function member(role: string, ...skillIds: string[]): CjkMember {
  return { id: createNonSecureContextUuid(), model: '', role, skillIds }
}

export function initialConfig(t: Translate): CjkConfig {
  return {
    mode: 'heming',
    members: [
      member(t('orcaCjk.planRole', 'Planner'), 'plan'),
      member(t('orcaCjk.reviewRole', 'Verifier'), 'verify')
    ],
    editor: member(t('orcaCjk.finalRole', 'Editor'), 'synthesize'),
    skills: [
      {
        id: 'plan',
        name: t('orcaCjk.planSkill', 'Planning'),
        content: t(
          'orcaCjk.planText',
          'Propose a practical approach to the goal. State your evidence, assumptions and acceptance criteria.'
        )
      },
      {
        id: 'verify',
        name: t('orcaCjk.verifySkill', 'Fact check'),
        content: t(
          'orcaCjk.verifyText',
          'Solve the task independently. Check key figures and constraints. Provide verifiable counterexamples for potential omissions.'
        )
      },
      {
        id: 'synthesize',
        name: t('orcaCjk.synthesisSkill', 'Synthesis'),
        content: t(
          'orcaCjk.synthesisText',
          'Check the claims against the original task. Favor verifiable evidence. Lead with the full conclusion and explain any unresolved disagreements.'
        )
      }
    ],
    concurrency: 3,
    maxCalls: 7
  }
}

export function activeAuthors(config: CjkConfig): CjkMember[] {
  return config.mode === 'single' ? config.members.slice(0, 1) : config.members
}

export function Team({
  config,
  keys,
  models,
  library,
  onManage,
  onChange,
  attempted
}: {
  config: CjkConfig
  keys: CjkProfile['keys']
  models: Record<string, string[]>
  library: CjkSkill[]
  onManage: () => void
  onChange: (next: CjkConfig) => void
  attempted: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const { mode, members, editor, skills } = config
  const single = mode === 'single'
  const authors = activeAuthors(config)
  const primary = members[0].keyId ?? 'default'
  const authorKeys = new Set(members.map((person) => person.keyId ?? 'default'))
  const alternate = keys.find((k) => !authorKeys.has(k.id))
  const preset =
    mode === 'heming' &&
    keys.some((k) => k.id === (editor.keyId ?? 'default') && !authorKeys.has(k.id))
      ? 'premium'
      : mode
  const required = config.requiredMembers ?? (mode === 'heming' ? members.map((m) => m.id) : [])
  const removeLabel = t('orcaCjk.removeMember', 'Remove member')
  function chooseMode(next: string): void {
    if (next !== 'single' && next !== 'team' && next !== 'heming' && next !== 'premium') {
      return
    }
    const updated = [...members]
    if (next !== 'single' && updated.length < 2) {
      updated.push(member(t('orcaCjk.reviewRole', 'Verifier')))
    }
    const keyId = next === 'premium' ? alternate?.id : next === 'heming' ? primary : undefined
    onChange({
      ...config,
      mode: next === 'premium' ? 'heming' : next,
      members: updated,
      requiredMembers: undefined,
      reviewStyle: 'batch',
      editor:
        keyId && keyId !== (editor.keyId ?? 'default') ? { ...editor, keyId, model: '' } : editor
    })
  }

  function removeSkill(id: string): void {
    const detach = (m: CjkMember) => ({ ...m, skillIds: m.skillIds.filter((i) => i !== id) })
    onChange({
      ...config,
      skills: skills.filter((s) => s.id !== id),
      members: members.map(detach),
      editor: detach(editor)
    })
  }

  function row(person: CjkMember, index: number): React.JSX.Element {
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
      <div
        key={person.id}
        className="grid min-w-0 grid-cols-[1fr_1fr] items-center gap-2 max-md:rounded-md max-md:border max-md:p-3 md:grid-cols-[4.25rem_1fr_1fr_1.65fr_1.1fr_3.5rem_1.5rem]"
      >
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
          authors.some((m) => m.id !== person.id && m.model.trim() === person.model.trim()) && (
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

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ToggleGroup
          type="single"
          variant="segmented-card"
          size="sm"
          className="w-fit max-w-full sm:grid-cols-4"
          value={preset}
          onValueChange={chooseMode}
          aria-label={t('orcaCjk.mode', 'Collaboration mode')}
        >
          <ToggleGroupItem value="single">{t('orcaCjk.single', 'Single model')}</ToggleGroupItem>
          <ToggleGroupItem value="team">
            {t('orcaCjk.economyTeam', 'Economy synthesis')}
          </ToggleGroupItem>
          <ToggleGroupItem value="heming">
            {t('orcaCjk.economyReview', 'Economy review')}
          </ToggleGroupItem>
          <ToggleGroupItem value="premium" disabled={!alternate}>
            {t('orcaCjk.premium', 'Flagship finish')}
          </ToggleGroupItem>
        </ToggleGroup>
        {!single && (
          <Button
            variant="outline"
            size="toolbar"
            disabled={members.length >= 12}
            onClick={() => {
              const extra = member('')
              onChange({
                ...config,
                members: [...members, extra],
                requiredMembers:
                  config.requiredMembers && mode === 'heming'
                    ? [...required, extra.id]
                    : config.requiredMembers
              })
            }}
          >
            <Plus />
            {t('orcaCjk.newMember', 'Add member')}
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        {single
          ? t('orcaCjk.oneDetail', 'The first member answers with their assigned skills.')
          : mode === 'team'
            ? t(
                'orcaCjk.teamDetail',
                'Members work independently. The editor combines their responses into one answer.'
              )
            : t(
                'orcaCjk.hemingDetail',
                'Orca Heming uses peer reviews to refine the final answer. Members can sometimes identify one another in small groups.'
              )}
      </p>
      {mode === 'heming' && (
        <div className="flex flex-wrap items-center gap-2">
          <Choice
            label={t('orcaCjk.reviewStyle', 'Review style')}
            value={config.reviewStyle ?? 'batch'}
            choices={{
              batch: t('orcaCjk.batch', 'Batch review'),
              'per-draft': t('orcaCjk.perDraft', 'Review each draft')
            }}
            onChange={(reviewStyle) =>
              onChange({ ...config, reviewStyle: reviewStyle === 'batch' ? 'batch' : 'per-draft' })
            }
          />
          {config.reviewStyle === 'per-draft' && (
            <Label variant="dialog">
              {t('orcaCjk.reviewers', 'Reviewers per draft')}
              <Choice
                label={t('orcaCjk.reviewers', 'Reviewers per draft')}
                value={String(config.reviewersPerDraft ?? 1)}
                choices={Object.fromEntries(members.slice(1).map((_, i) => [i + 1, String(i + 1)]))}
                onChange={(n) => onChange({ ...config, reviewersPerDraft: Number(n) })}
              />
            </Label>
          )}
          <p className="text-xs text-muted-foreground">
            {preset === 'premium'
              ? t('orcaCjk.selectPremium', 'Choose the flagship model for the editor below.')
              : !alternate
                ? t(
                    'orcaCjk.addPremium',
                    'A flagship editor needs a key separate from all authors.'
                  )
                : null}
          </p>
        </div>
      )}
      <div className="hidden items-center gap-2 text-xs text-muted-foreground md:grid md:grid-cols-[4.25rem_1fr_1fr_1.65fr_1.1fr_3.5rem_1.5rem]">
        <span />
        <span>{t('orcaCjk.role', 'Role or assignment')}</span>
        <span>{t('orcaCjk.key', 'Key')}</span>
        <span>{t('orcaCjk.model', 'Model ID')}</span>
        <span>{t('orcaCjk.skills', 'Skills')}</span>
        {!single && <span className="text-center">{t('orcaCjk.required', 'Required')}</span>}
      </div>
      {authors.map(row)}
      {!single && <div className="border-t pt-3">{row(editor, -1)}</div>}
      {!single && (
        <p className="text-xs text-muted-foreground">
          {t(
            'orcaCjk.requiredNote',
            'The editor can continue if an optional member is unavailable. At least one draft is required.'
          )}
        </p>
      )}
    </section>
  )
}
