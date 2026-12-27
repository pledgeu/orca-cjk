import type { CjkConfig, CjkMember, CjkProfile, CjkRun } from '#shared/orca-cjk'

export type Model = { keyId: string; model: string }

export function modelOf(run?: CjkRun): Model | undefined {
  const member = run?.snapshot?.members[0] ?? run?.steps[0]
  return member && { keyId: member.keyId ?? 'default', model: member.model }
}

export function selectChatModel(
  profile: CjkProfile | undefined,
  choice: Model | undefined,
  repository: boolean
) {
  const saved = profile?.config
  const first = saved?.members[0]
  const preferred = choice?.keyId ?? first?.keyId ?? 'default'
  const key = profile?.keys.find((item) => item.id === preferred) ?? profile?.keys[0]
  const model =
    (key?.id === preferred ? (choice?.model ?? first?.model) : '') ||
    (key?.models?.length === 1 ? key.models[0].id : '')
  const config = chatConfig(saved, { keyId: key?.id ?? 'default', model }, repository)
  return { key, model, config }
}

function chatConfig(saved: CjkConfig | undefined, choice: Model, repository: boolean): CjkConfig {
  const member = saved?.mode === 'single' ? saved.members[0] : undefined
  const first: CjkMember =
    member && (member.keyId ?? 'default') === choice.keyId
      ? member
      : { id: 'chat', model: choice.model, role: '', skillIds: [] }
  return {
    concurrency: 1,
    ...saved,
    maxCalls: repository
      ? Math.min(145, Math.max(30, saved?.maxCalls ?? 30))
      : (saved?.maxCalls ?? 7),
    mode: 'single',
    members: [{ ...first, ...choice }],
    requiredMembers: undefined,
    editor: { id: 'editor', role: '', model: '', skillIds: [] },
    skills: saved?.skills.filter((skill) => first.skillIds.includes(skill.id)) ?? []
  }
}
