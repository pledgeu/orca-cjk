// @protected-copy scope=file
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { useState } from 'react'
import { BookOpen, Plus } from 'lucide-react'
import type { CjkSkill } from '#shared/orca-cjk'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'

function SkillEditor({
  initial,
  skills,
  onSave,
  onCancel,
  onDelete
}: {
  initial: CjkSkill
  skills: CjkSkill[]
  onSave: (skill: CjkSkill) => void
  onCancel: () => void
  onDelete: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [name, setName] = useState(initial.name)
  const [content, setContent] = useState(initial.content)
  const [error, setError] = useState('')
  const existing = skills.some((s) => s.id === initial.id)

  function save(): void {
    if (!name.trim() || !content.trim() || name.length > 100) {
      setError(
        t('orcaCjk.missingSkill', 'Enter a skill name (up to 100 characters) and instructions.')
      )
    } else if (skills.some((s) => s.id !== initial.id && s.name === name.trim())) {
      setError(t('orcaCjk.duplicateSkill', 'This skill name is taken. Choose a different name.'))
    } else {
      onSave({ id: initial.id, name: name.trim(), content: content.trim() })
    }
  }
  return (
    <div className="space-y-3 p-3">
      <Label htmlFor="cjk-skill-name">{t('orcaCjk.skillName', 'Skill name')}</Label>
      <Input
        id="cjk-skill-name"
        maxLength={100}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <Label htmlFor="cjk-skill-content">{t('orcaCjk.instructions', 'Instructions')}</Label>
      <Textarea
        id="cjk-skill-content"
        className="h-36 resize-y"
        maxLength={32000}
        value={content}
        onChange={(e) => setContent(e.target.value)}
      />
      <p className="text-xs text-muted-foreground">
        {existing
          ? t('orcaCjk.updateSkill', 'Changes and deletion affect everyone using this skill.')
          : t(
              'orcaCjk.textSkill',
              'This text belongs to this setup. Use the Skills tab to manage shared files.'
            )}
      </p>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <div className="flex items-center justify-end gap-1">
        {existing && (
          <Button variant="ghost-destructive" size="toolbar" className="mr-auto" onClick={onDelete}>
            {t('orcaCjk.deleteSkill', 'Delete skill')}
          </Button>
        )}
        <Button variant="ghost" size="toolbar" onClick={onCancel}>
          {t('orcaCjk.cancel', 'Cancel')}
        </Button>
        <Button variant="secondary" size="toolbar" onClick={save}>
          {existing
            ? t('orcaCjk.update', 'Apply changes')
            : t('orcaCjk.addSkill', 'Add and select')}
        </Button>
      </div>
    </div>
  )
}

export function SkillPicker({
  label,
  skills,
  library,
  selected,
  onChange,
  onSave,
  onManage,
  onDelete
}: {
  label: string
  skills: CjkSkill[]
  library: CjkSkill[]
  onManage: () => void
  selected: string[]
  onChange: (ids: string[]) => void
  onSave: (skill: CjkSkill) => void
  onDelete: (id: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [draft, setDraft] = useState<CjkSkill | null>(null)
  const options = [...skills, ...library.filter((item) => !skills.some((s) => s.id === item.id))]
  const first = skills.find((s) => s.id === selected[0])
  return (
    <Popover onOpenChange={() => setDraft(null)}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="w-full min-w-0 justify-start"
          aria-label={t('orcaCjk.skillsLabel', '{{label}} skills', { label })}
        >
          <BookOpen className="size-3.5 text-muted-foreground" />
          <span className="truncate">
            {first?.name ?? t('orcaCjk.selectSkills', 'Choose skills')}
          </span>
          {selected.length > 1 && (
            <span className="text-xs text-muted-foreground">+{selected.length - 1}</span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        tone="security"
        scrollable
        className="w-96 max-w-[calc(100vw-2rem)] max-h-[min(30rem,var(--radix-popover-content-available-height))]"
      >
        {draft ? (
          <SkillEditor
            initial={draft}
            skills={skills}
            onSave={(skill) => {
              onSave(skill)
              setDraft(null)
            }}
            onCancel={() => setDraft(null)}
            onDelete={() => {
              onDelete(draft.id)
              setDraft(null)
            }}
          />
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-1 border-b p-2 pl-3">
              <span className="text-sm font-medium">
                {t('orcaCjk.skillsLabel', '{{label}} skills', { label })}
              </span>
              <Button variant="ghost" size="xs" onClick={onManage}>
                {t('orcaCjk.library', 'Skill library')}
              </Button>
              <Button
                variant="outline"
                size="xs"
                disabled={skills.length >= 50}
                onClick={() =>
                  setDraft({ id: createNonSecureContextUuid(), name: '', content: '' })
                }
              >
                <Plus />
                {t('orcaCjk.newSkill', 'Add text')}
              </Button>
            </div>
            <p className="px-3 pt-2 text-xs text-muted-foreground">
              {t(
                'orcaCjk.skillPrivacy',
                'Selected instructions are sent to the model as text. Models can repeat them.'
              )}
            </p>
            <div className="p-1">
              {options.map((skill) => (
                <div
                  key={skill.id}
                  className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent"
                >
                  <Label className="min-w-0 flex-1">
                    <Checkbox
                      checked={selected.includes(skill.id)}
                      disabled={!skills.includes(skill) && skills.length >= 50}
                      onCheckedChange={(checked) => {
                        if (checked && !skills.includes(skill)) {
                          onSave(skill)
                          return
                        }
                        onChange(
                          checked
                            ? [...selected, skill.id]
                            : selected.filter((id) => id !== skill.id)
                        )
                      }}
                    />
                    <span className="truncate">{skill.name}</span>
                    {skill.digest && (
                      <span className="font-mono text-xs text-muted-foreground">
                        {skill.digest.slice(0, 8)}
                      </span>
                    )}
                  </Label>
                  {!skill.source && (
                    <Button variant="ghost" size="xs" onClick={() => setDraft(skill)}>
                      {t('orcaCjk.edit', 'Edit')}
                    </Button>
                  )}
                </div>
              ))}
            </div>
          </>
        )}
      </PopoverContent>
    </Popover>
  )
}
