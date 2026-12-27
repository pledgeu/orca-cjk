import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { useRef, useState } from 'react'
import { BookOpen, FileUp, Plus } from 'lucide-react'
import { extractFrontMatter } from '#shared/markdown/markdown-front-matter'
import { summarizeSkillMarkdown } from '#shared/skills/discovery/skill-metadata'
import type { CjkSkill } from '#shared/orca-cjk'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'

async function parseSkillFile(file: File) {
  if (file.size > 256 * 1024) {
    throw new Error('File too large')
  }
  const text = await file.text()
  const body = (extractFrontMatter(text)?.body ?? text).trim()
  if (!body || body.length > 32_000) {
    throw new Error('Invalid skill length')
  }
  return {
    name: summarizeSkillMarkdown(text).name ?? file.name.replace(/\.md$/i, ''),
    content: body
  }
}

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
  const fileInput = useRef<HTMLInputElement>(null)
  const [name, setName] = useState(initial.name)
  const [content, setContent] = useState(initial.content)
  const [error, setError] = useState('')
  const [importing, setImporting] = useState(false)
  const existing = skills.some((s) => s.id === initial.id)

  async function readSkill(file: File): Promise<void> {
    setImporting(true)
    setError('')
    try {
      const skill = await parseSkillFile(file)
      setName(skill.name)
      setContent(skill.content)
    } catch {
      setError(
        t('orcaCjk.importError', 'Use a UTF-8 Markdown file with a body of 1 to 32,000 characters.')
      )
    }
    setImporting(false)
  }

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
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor="cjk-skill-name">{t('orcaCjk.skillName', 'Skill name')}</Label>
        <input
          hidden
          type="file"
          ref={fileInput}
          accept=".md"
          onChange={(e) => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (file) {
              void readSkill(file)
            }
          }}
        />
        <Button
          variant="outline"
          size="xs"
          disabled={importing}
          onClick={() => fileInput.current?.click()}
        >
          <FileUp />
          {t('orcaCjk.import', 'Import SKILL.md')}
        </Button>
      </div>
      <Input
        id="cjk-skill-name"
        maxLength={100}
        value={name}
        onChange={(e) => setName(e.target.value)}
        disabled={importing}
      />
      <Label htmlFor="cjk-skill-content">{t('orcaCjk.instructions', 'Instructions')}</Label>
      <Textarea
        id="cjk-skill-content"
        className="h-36 resize-y"
        maxLength={32000}
        value={content}
        onChange={(e) => setContent(e.target.value)}
        disabled={importing}
      />
      <p className="text-xs text-muted-foreground">
        {existing
          ? t('orcaCjk.updateSkill', 'Changes and deletion affect everyone using this skill.')
          : t(
              'orcaCjk.textSkill',
              'Only the file body is imported as text instructions for this member.'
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
        <Button variant="secondary" size="toolbar" disabled={importing} onClick={save}>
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
  selected,
  onChange,
  onSave,
  onDelete
}: {
  label: string
  skills: CjkSkill[]
  selected: string[]
  onChange: (ids: string[]) => void
  onSave: (skill: CjkSkill) => void
  onDelete: (id: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [draft, setDraft] = useState<CjkSkill | null>(null)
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
            <div className="flex items-center justify-between border-b p-2 pl-3">
              <span className="text-sm font-medium">
                {t('orcaCjk.skillsLabel', '{{label}} skills', { label })}
              </span>
              <Button
                variant="outline"
                size="xs"
                disabled={skills.length >= 50}
                onClick={() =>
                  setDraft({ id: createNonSecureContextUuid(), name: '', content: '' })
                }
              >
                <Plus />
                {t('orcaCjk.newSkill', 'Create or import')}
              </Button>
            </div>
            <div className="p-1">
              {skills.map((skill) => (
                <div
                  key={skill.id}
                  className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent"
                >
                  <Label className="min-w-0 flex-1">
                    <Checkbox
                      checked={selected.includes(skill.id)}
                      onCheckedChange={(checked) =>
                        onChange(
                          checked
                            ? [...selected, skill.id]
                            : selected.filter((id) => id !== skill.id)
                        )
                      }
                    />
                    <span className="truncate">{skill.name}</span>
                  </Label>
                  <Button variant="ghost" size="xs" onClick={() => setDraft(skill)}>
                    {t('orcaCjk.edit', 'Edit')}
                  </Button>
                </div>
              ))}
            </div>
          </>
        )}
      </PopoverContent>
    </Popover>
  )
}
