import { useRef, useState } from 'react'
import { ChevronRight, FileUp, Plus } from 'lucide-react'
import type { CjkConfig, CjkMember, CjkSkill, OrcaCjkApi } from '#shared/orca-cjk'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { actionError, Confirm } from './CjkControls'

export function changedSkills(config: CjkConfig, library: CjkSkill[]) {
  return config.skills.flatMap((saved) => {
    if (!saved.source) {
      return []
    }
    const latest = library.find((item) => item.id === saved.id && item.source === saved.source)
    if (latest && saved.digest === latest.digest) {
      return []
    }
    const key = JSON.stringify([saved.id, saved.source, saved.digest, latest?.digest])
    return [{ saved, latest, key }]
  })
}

export function updateSkill(config: CjkConfig, old: CjkSkill, next?: CjkSkill): CjkConfig {
  function replace(member: CjkMember): CjkMember {
    return {
      ...member,
      skillIds: member.skillIds.flatMap((id) => (id !== old.id ? [id] : next ? [next.id] : []))
    }
  }
  return {
    ...config,
    skills: config.skills.flatMap((s) => (s.id !== old.id ? [s] : next ? [next] : [])),
    members: config.members.map(replace),
    editor: replace(config.editor)
  }
}

type SkillDraft = { name: string; content: string; original?: CjkSkill }

async function saveSkill(
  api: OrcaCjkApi,
  config: CjkConfig,
  t: Translate,
  draft?: SkillDraft,
  file?: File
): Promise<CjkSkill> {
  if (file) {
    if (file.size > 256 * 1024) {
      throw new Error(
        t('orcaCjk.importError', 'Use a UTF-8 Markdown file with a body of 1 to 32,000 characters.')
      )
    }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
    return api.importSkill('file', text)
  }
  const name = draft?.name.trim()
  if (!draft || !name || (!draft.original && !draft.content.trim())) {
    throw new Error(
      t('orcaCjk.missingSkill', 'Enter a skill name (up to 100 characters) and instructions.')
    )
  }
  const edited = draft.original
  if (!edited) {
    return api.importSkill('paste', draft.content, name)
  }
  if (config.skills.some((s) => s.id === name && s.id !== edited.id)) {
    throw new Error(
      t('orcaCjk.duplicateSkill', 'This skill name is taken. Choose a different name.')
    )
  }
  return api.renameSkill(edited.id, name, edited.digest)
}

type SkillsProps = {
  api: OrcaCjkApi
  config: CjkConfig
  library: CjkSkill[]
  onChange: (config: CjkConfig) => void
  onLibrary: (library: CjkSkill[]) => void
}

export function Skills(props: SkillsProps): React.JSX.Element {
  const { api, config, library, onChange, onLibrary } = props
  const t = useTranslate()
  const input = useRef<HTMLInputElement>(null)
  const [filter, setFilter] = useState('')
  const [draft, setDraft] = useState<SkillDraft>()
  const [deleting, setDeleting] = useState<CjkSkill>()
  const [busy, setBusy] = useState(false)
  const [reminder, setReminder] = useState(false)
  const [error, setError] = useState('')
  const edited = draft?.original
  async function save(file?: File): Promise<void> {
    setBusy(true)
    setError('')
    try {
      const result = await saveSkill(api, config, t, draft, file)
      if (edited && config.skills.some((s) => s.id === edited.id && s.source === edited.source)) {
        onChange(updateSkill(config, edited, result))
        setReminder(true)
      }
      onLibrary([result, ...library.filter((s) => s.id !== result.id && s.id !== edited?.id)])
      setDraft(undefined)
      setFilter('')
    } catch (reason) {
      setError(actionError(t, reason))
    }
    setBusy(false)
  }
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          className="min-w-32 flex-1"
          type="search"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          aria-label={t('orcaCjk.searchSkills', 'Search skills')}
          placeholder={t('orcaCjk.searchSkills', 'Search skills')}
        />
        <input
          type="file"
          hidden
          accept=".md"
          ref={input}
          onChange={(e) => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (file) {
              void save(file)
            }
          }}
        />
        <Button
          variant="ghost"
          size="sm"
          disabled={busy || !!draft}
          onClick={async () => {
            setBusy(true)
            setError('')
            try {
              onLibrary(await api.listSkills())
            } catch (reason) {
              setError(actionError(t, reason))
            }
            setBusy(false)
          }}
        >
          {t('orcaCjk.refresh', 'Refresh')}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={busy || !!draft}
          onClick={() => input.current?.click()}
        >
          <FileUp />
          {t('orcaCjk.import', 'Import SKILL.md')}
        </Button>
        <Button
          size="sm"
          disabled={busy || !!draft}
          onClick={() => setDraft({ name: '', content: '' })}
        >
          <Plus />
          {t('orcaCjk.createSkill', 'Create or paste')}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {t(
          'orcaCjk.libraryInfo',
          'Choose library skills in Setup. This device stores a plain text copy of assigned skills.'
        )}{' '}
        {t(
          'orcaCjk.skillPrivacy',
          'Selected instructions are sent to the model as text. Models can repeat them.'
        )}
      </p>
      {reminder && (
        <p role="status" className="text-xs">
          {t(
            'orcaCjk.syncSkill',
            'The library file changed. Save the setup to update its separate local copy and assignments.'
          )}
        </p>
      )}
      {draft && (
        <form
          className="space-y-3 rounded-lg border p-3"
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          <Label variant="dialog" htmlFor="cjk-library-name">
            {t('orcaCjk.skillName', 'Skill name')}
          </Label>
          <Input
            id="cjk-library-name"
            value={draft.name}
            maxLength={100}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            disabled={busy}
            required
          />
          {!edited && (
            <>
              <Label variant="dialog" htmlFor="cjk-library-content">
                {t('orcaCjk.instructions', 'Instructions')}
              </Label>
              <Textarea
                id="cjk-library-content"
                className="min-h-32"
                value={draft.content}
                maxLength={32000}
                onChange={(e) => setDraft({ ...draft, content: e.target.value })}
                disabled={busy}
                required
              />
            </>
          )}
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => setDraft(undefined)}
            >
              {t('orcaCjk.cancel', 'Cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={busy}>
              {edited ? t('orcaCjk.rename', 'Rename') : t('orcaCjk.create', 'Create skill')}
            </Button>
          </div>
        </form>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive wrap-anywhere">
          {error}
        </p>
      )}
      <SkillList
        config={config}
        library={library}
        filter={filter}
        disabled={busy || !!draft}
        onChange={onChange}
        onEdit={setDraft}
        onDelete={setDeleting}
      />
      {deleting && (
        <Confirm
          destructive
          title={deleting.name}
          label={t('orcaCjk.deleteSkill', 'Delete skill')}
          description={t(
            'orcaCjk.deleteSkillConfirm',
            'Remove the local file and detach the skill from this setup?'
          )}
          onClose={() => setDeleting(undefined)}
          onConfirm={async () => {
            await api.deleteSkill(deleting.id, deleting.digest)
            onLibrary(library.filter((s) => s.id !== deleting.id))
            if (config.skills.some((s) => s.id === deleting.id && s.source === deleting.source)) {
              onChange(updateSkill(config, deleting))
              setReminder(true)
            }
          }}
        />
      )}
    </div>
  )
}

function SkillList({
  config,
  library,
  filter,
  disabled,
  onChange,
  onEdit,
  onDelete
}: Pick<SkillsProps, 'config' | 'library' | 'onChange'> & {
  filter: string
  disabled: boolean
  onEdit: (draft: SkillDraft) => void
  onDelete: (skill: CjkSkill) => void
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const changes = changedSkills(config, library).map((change) => change.latest)
  const visible = library.filter((skill) =>
    [skill.name, skill.description, skill.digest].some((s) =>
      s?.toLowerCase().includes(filter.trim().toLowerCase())
    )
  )
  const sources = {
    personal: t('orcaCjk.personal', 'Personal'),
    paste: t('orcaCjk.paste', 'Pasted'),
    project: t('orcaCjk.project', 'Project')
  }
  return (
    <>
      {!visible.length && (
        <p className="py-6 text-center text-sm text-muted-foreground">
          {filter
            ? t('orcaCjk.noSkills', 'No matching skills.')
            : t(
                'orcaCjk.emptySkills',
                'Import a SKILL.md file or paste instructions to start a library.'
              )}
        </p>
      )}
      <div className="divide-y">
        {visible.map((skill) => {
          const collision = config.skills.some(
            (s) => s.id === skill.id && s.source !== skill.source
          )
          return (
            <details key={skill.id} className="group py-2">
              <summary className="flex min-h-8 cursor-pointer list-none flex-wrap items-center gap-2 text-sm">
                <ChevronRight className="size-4 group-open:rotate-90" />
                <span className="mr-auto wrap-anywhere font-medium">{skill.name}</span>
                {changes.includes(skill) && (
                  <span className="text-xs">{t('orcaCjk.changed', 'Skill changed')}</span>
                )}
                <span className="text-xs text-muted-foreground">
                  {skill.source && sources[skill.source]}
                </span>
                <span className="font-mono text-xs text-muted-foreground">
                  {skill.digest?.slice(0, 8)}
                </span>
              </summary>
              <div className="space-y-2 py-2 pl-6">
                {skill.description && <p className="wrap-anywhere text-sm">{skill.description}</p>}
                <p className="scrollbar-sleek max-h-64 overflow-auto rounded-md bg-muted p-3 font-mono text-xs select-text whitespace-pre-wrap wrap-anywhere">
                  {skill.content}
                </p>
                {collision && (
                  <p role="alert" className="text-xs text-destructive">
                    {t(
                      'orcaCjk.idConflict',
                      'This ID is in use in Setup. Rename the library skill to make it available.'
                    )}
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <span className="mr-auto text-xs text-muted-foreground">
                    {skill.updatedAt && new Date(skill.updatedAt).toLocaleString(locale)}
                  </span>
                  {changes.includes(skill) && (
                    <Button
                      variant="outline"
                      size="xs"
                      onClick={() => onChange(updateSkill(config, skill, skill))}
                    >
                      {t('orcaCjk.useLatest', 'Use new version')}
                    </Button>
                  )}
                  {skill.source !== 'project' && (
                    <>
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={disabled}
                        onClick={() =>
                          onEdit({ name: skill.name, content: skill.content, original: skill })
                        }
                      >
                        {t('orcaCjk.rename', 'Rename')}
                      </Button>
                      <Button
                        size="xs"
                        variant="ghost-destructive"
                        disabled={disabled}
                        onClick={() => onDelete(skill)}
                      >
                        {t('orcaCjk.deleteSkill', 'Delete skill')}
                      </Button>
                    </>
                  )}
                </div>
              </div>
            </details>
          )
        })}
      </div>
    </>
  )
}
