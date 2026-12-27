import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { Plus } from 'lucide-react'
import type { CjkConfig, CjkMember } from '#shared/orca-cjk'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { Choice } from './CjkControls'
import { MemberRow, type TeamProps } from './CjkMemberRow'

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

export function Team(props: TeamProps): React.JSX.Element {
  const { config, keys, onChange } = props
  const t = useTranslate()
  const { mode, members, editor } = config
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
      {authors.map((person, index) => (
        <MemberRow {...props} key={person.id} person={person} index={index} required={required} />
      ))}
      {!single && (
        <div className="border-t pt-3">
          <MemberRow {...props} person={editor} index={-1} required={required} />
        </div>
      )}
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
