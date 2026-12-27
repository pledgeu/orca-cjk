import type { CjkConnection, CjkMember, CjkRequest, CjkRun, CjkStep } from '#shared/orca-cjk'
import { cjkPlannedCalls } from '#shared/orca-cjk-cost'
import { memberInstructions } from './collaboration-prompts'
import { validateConnection } from './gateway'
import { echoesCredential } from './gateway-response'

export type Retry = { source: CjkRun; stepId: string; repair?: boolean }
export type Resume = Retry | { source: CjkRun; rotate: true }

function retryTarget(resume?: Resume) {
  if (!resume || 'rotate' in resume) {
    return
  }
  const previous = resume.source.steps.find((step) => step.id === resume.stepId)
  if (
    !previous ||
    previous.errorCode === 'content_filter' ||
    previous.finishReason === 'content_filter' ||
    (resume.repair
      ? previous.stage !== 'review' || previous.status !== 'needs_repair'
      : previous.reused || !['blocked', 'failed', 'unknown', 'cancelled'].includes(previous.status))
  ) {
    throw new Error('该步骤不可重试。')
  }
  return previous
}

function validatePlan(config: CjkRequest, authors: CjkMember[], planned: number) {
  const { prompt, mode, maxCalls, concurrency } = config
  if (!prompt.trim() || authors.length < (mode === 'single' ? 1 : 2) || authors.length > 12) {
    throw new Error('请填写任务，并检查作答成员数量。')
  }
  if (!Number.isInteger(maxCalls) || planned > maxCalls) {
    throw new Error(`本轮需要 ${planned} 次模型请求，超出调用上限。`)
  }
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 12) {
    throw new Error('并发数应为 1 至 12 的整数。')
  }
  const count = config.reviewersPerDraft ?? 1
  if (
    mode === 'heming' &&
    config.reviewStyle === 'per-draft' &&
    (!Number.isInteger(count) || count < 1 || count >= authors.length)
  ) {
    throw new Error('每份初稿的评审人数需大于零且少于作答人数。')
  }
  const required = new Set(
    mode === 'single'
      ? [authors[0].id]
      : (config.requiredMembers ?? (mode === 'heming' ? authors.map((member) => member.id) : []))
  )
  if ([...required].some((memberId) => !authors.some((member) => member.id === memberId))) {
    throw new Error('请检查必需成员配置。')
  }
  return required
}

function prepareMembers(
  request: CjkRequest,
  participants: CjkMember[],
  connections: ReadonlyMap<string, CjkConnection>
) {
  const { skills } = request
  const skillMap = new Map(skills.map((skill) => [skill.id, skill]))
  const instructions = new Map<string, string>()
  const gateways = new Map<string, CjkConnection>()
  for (const member of participants) {
    if (!member.id || instructions.has(member.id) || skillMap.size !== skills.length) {
      throw new Error('成员和 Skill 均需使用各自唯一的标识。')
    }
    if (!member.model.trim() || member.model.trim() === 'orca-cjk/heming') {
      throw new Error('请为每位参与者选择网关提供的模型 ID。')
    }
    const keyId = member.keyId ?? 'default'
    const connection = connections.get(keyId)
    if (!connection) {
      throw new Error('成员指定的 Key 尚未绑定，请检查连接设置。')
    }
    gateways.set(keyId, validateConnection(connection))
    instructions.set(member.id, memberInstructions(member, skillMap))
  }
  const body = JSON.stringify(request)
  for (const { apiKey } of gateways.values()) {
    if (echoesCredential(body, apiKey)) {
      throw new Error('请从任务和成员配置中移除凭据。')
    }
  }
  return { instructions, gateways }
}

export function planCollaboration(
  id: string,
  connections: ReadonlyMap<string, CjkConnection>,
  request: CjkRequest,
  resume?: Resume
) {
  const { prompt, skills, ...options } = request
  const settings = structuredClone(options)
  const config = { ...settings, prompt, skills }
  const { members, editor, mode } = config
  const authors = mode === 'single' ? members.slice(0, 1) : members
  const participants = mode === 'single' ? authors : [...authors, editor]
  const previous = retryTarget(resume)
  const repair = resume && 'repair' in resume && resume.repair
  const planned = resume ? (repair ? 2 : 1) : cjkPlannedCalls(config)
  const required = validatePlan(config, authors, planned)
  const { instructions, gateways } = prepareMembers(request, participants, connections)
  const source = resume?.source
  if (
    source &&
    (source.status === 'running' ||
      source.id === id ||
      source.mode !== mode ||
      (source.prompt !== undefined && source.prompt !== prompt) ||
      (resume && 'rotate' in resume && (mode === 'single' || source.status !== 'completed')))
  ) {
    throw new Error('原始任务与当前配置不匹配。')
  }
  const state: CjkRun = {
    id,
    mode,
    seq: 0,
    startedAt: Date.now(),
    status: 'running',
    steps: [],
    calls: 0,
    attempted: 0,
    planned,
    sourceId: source?.id,
    prompt,
    snapshot: {
      ...settings,
      skills: skills.map(({ id, name, source, digest, updatedAt }) => ({
        id,
        name,
        source,
        digest,
        updatedAt
      }))
    }
  }

  function queue(stage: CjkStep['stage'], member: CjkMember, targetIds?: string[]): CjkStep {
    const keyId = member.keyId ?? 'default'
    const seq = state.steps.length + 1
    const step: CjkStep = {
      id: `${id}:${seq}`,
      seq,
      stage,
      memberId: member.id,
      keyId,
      model: member.model,
      host: new URL(gateways.get(keyId)!.baseUrl).host,
      status: 'queued',
      sent: false,
      billed: 'none',
      targetIds,
      repeated: authors.filter((author) => author.model === member.model).length > 1
    }
    state.steps.push(step)
    return step
  }

  let retry: CjkStep | undefined
  if (source) {
    for (const step of structuredClone(source.steps)) {
      if (step.id === previous?.id) {
        const member = participants.find((item) => item.id === step.memberId)
        if (!member) {
          throw new Error('无法找到原成员。')
        }
        retry = queue(step.stage, member, step.targetIds)
        if (retry.keyId !== step.keyId || retry.host !== step.host || retry.model !== step.model) {
          throw new Error('成员的网关或模型已更改，请重新创建任务。')
        }
      } else if (step.stage !== 'final' || (previous && !repair)) {
        state.steps.push(reuse(step))
      }
    }
  } else {
    for (const author of authors) {
      queue('draft', author)
    }
  }
  const drafts = state.steps.filter((step) => step.stage === 'draft')
  if (drafts.some((step) => step.status === 'completed' && !step.text)) {
    throw new Error('原始任务未保存作答正文，无法重试。')
  }
  return { config, state, authors, instructions, gateways, required, drafts, retry, repair, queue }
}

function reuse(step: CjkStep): CjkStep {
  delete step.requestId
  delete step.usage
  delete step.costEstimate
  delete step.currency
  delete step.price
  return { ...step, reused: true, sent: false, billed: 'none' }
}
