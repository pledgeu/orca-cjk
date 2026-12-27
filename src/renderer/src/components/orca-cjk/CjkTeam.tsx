import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { useState } from 'react'
import { ChevronDown, Plus, X } from 'lucide-react'
import type { CjkConfig, CjkMember, CjkProfile, CjkSkill } from '#shared/orca-cjk'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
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
import { SkillPicker } from './CjkSkillPicker'

function member(role: string, ...skillIds: string[]): CjkMember {
  return { id: createNonSecureContextUuid(), model: '', role, skillIds }
}

export function initialConfig(t: Translate): CjkConfig {
  return {
    mode: 'team',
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

export function plannedCalls(config: CjkConfig): number {
  if (config.mode === 'single') {
    return 1
  }
  return config.members.length * (config.mode === 'heming' ? 2 : 1) + 1
}

function ModelPicker({
  label,
  models,
  value,
  onChange,
  missing
}: {
  label: string
  models: string[]
  value: string
  onChange: (model: string) => void
  missing: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const title = t('orcaCjk.chooseModel', 'Choose a model for {{label}}', { label })
  return (
    <div className="relative min-w-0">
      <Input
        variant="code"
        className="h-8"
        aria-label={t('orcaCjk.modelLabel', '{{label}} model ID', { label })}
        spellCheck={false}
        maxLength={256}
        placeholder={
          models.length
            ? t('orcaCjk.selectOrEnter', 'Select or enter a model ID')
            : t('orcaCjk.enterModel', 'Enter a model ID')
        }
        adornment={models.length ? 'trailing' : 'none'}
        aria-invalid={missing}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      {models.length > 0 && (
        <Popover open={open} onOpenChange={setOpen}>
          <Tooltip>
            <TooltipTrigger asChild>
              <PopoverTrigger asChild>
                <Button
                  size="icon-toolbar"
                  variant="ghost"
                  className="absolute top-0.5 right-0.5"
                  aria-label={title}
                >
                  <ChevronDown />
                </Button>
              </PopoverTrigger>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {title}
            </TooltipContent>
          </Tooltip>
          <PopoverContent tone="security" className="w-80 max-w-[calc(100vw-2rem)]" wheelScroll>
            <Command label={title}>
              <CommandInput placeholder={t('orcaCjk.searchModel', 'Search model IDs')} />
              <CommandList className="max-h-60">
                <CommandEmpty>
                  {t('orcaCjk.noMatch', 'No matches. Enter a model ID directly.')}
                </CommandEmpty>
                {models.map((id) => (
                  <CommandItem
                    key={id}
                    value={id}
                    selection="palette"
                    className="wrap-anywhere"
                    onSelect={() => {
                      onChange(id)
                      setOpen(false)
                    }}
                  >
                    {id}
                  </CommandItem>
                ))}
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
      )}
    </div>
  )
}

export function Team({
  config,
  keys,
  models,
  onChange,
  attempted
}: {
  config: CjkConfig
  keys: CjkProfile['keys']
  models: Record<string, string[]>
  onChange: (next: CjkConfig) => void
  attempted: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const { mode, members, editor, skills } = config
  const single = mode === 'single'
  const authors = activeAuthors(config)
  const uniqueModels = new Set(authors.map((m) => m.model.trim()).filter(Boolean))
  const removeLabel = t('orcaCjk.removeMember', 'Remove member')
  function chooseMode(next: string): void {
    if (next !== 'single' && next !== 'team' && next !== 'heming') {
      return
    }
    const nextMembers = [...members]
    if (next !== 'single' && nextMembers.length < 2) {
      nextMembers.push(member(t('orcaCjk.reviewRole', 'Verifier')))
    }
    onChange({ ...config, mode: next, members: nextMembers })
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
        className="grid min-w-0 grid-cols-[1fr_1fr] items-center gap-2 max-md:rounded-md max-md:border max-md:p-3 md:grid-cols-[4.25rem_1fr_1fr_1.7fr_1.1fr_1.5rem]"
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
          selected={person.skillIds}
          onChange={(skillIds) => patch({ skillIds })}
          onSave={saveSkill}
          onDelete={removeSkill}
        />
        {!isEditor && !single && members.length > 2 && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={`${removeLabel} ${index + 1}`}
                onClick={() =>
                  onChange({ ...config, members: members.filter((m) => m.id !== person.id) })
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
          className="w-fit grid-cols-3"
          value={mode}
          onValueChange={chooseMode}
          aria-label={t('orcaCjk.mode', 'Collaboration mode')}
        >
          <ToggleGroupItem value="single">{t('orcaCjk.single', 'Single model')}</ToggleGroupItem>
          <ToggleGroupItem value="team">{t('orcaCjk.team', 'Parallel')}</ToggleGroupItem>
          <ToggleGroupItem value="heming">{t('orcaCjk.heming', 'Orca Heming')}</ToggleGroupItem>
        </ToggleGroup>
        {!single && (
          <Button
            variant="outline"
            size="toolbar"
            disabled={members.length >= 12}
            onClick={() => onChange({ ...config, members: [...members, member('')] })}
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
                'Members draft independently and review one another anonymously. The editor uses all drafts and reviews to write one answer.'
              )}
      </p>
      <div className="hidden items-center gap-2 text-xs text-muted-foreground md:grid md:grid-cols-[4.25rem_1fr_1fr_1.7fr_1.1fr_1.5rem]">
        <span />
        <span>{t('orcaCjk.role', 'Role or assignment')}</span>
        <span>{t('orcaCjk.key', 'Key')}</span>
        <span>{t('orcaCjk.model', 'Model ID')}</span>
        <span>{t('orcaCjk.skills', 'Skills')}</span>
      </div>
      {authors.map(row)}
      {!single && <div className="border-t pt-3">{row(editor, -1)}</div>}
      {!single && uniqueModels.size < authors.length && authors.every((m) => m.model.trim()) && (
        <p className="text-xs text-muted-foreground">
          {t('orcaCjk.sameModel', 'Members sharing a model ID each make a separate request.')}
        </p>
      )}
    </section>
  )
}
