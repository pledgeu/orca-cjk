import { forEachWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import type { CjkConnection, CjkMember, CjkRequest, CjkRun, CjkStep } from '#shared/orca-cjk'
import {
  collectDrafts,
  draftMessages,
  finalMessages,
  memberInstructions,
  reviewAssignment
} from './collaboration-prompts'
import { completeChat, GatewayError, validateConnection, type ChatMessage } from './gateway'

type Assignment = {
  messages: ChatMessage[]
  parse?: (text: string) => CjkStep['reviews']
}

function prepare(request: CjkRequest, connections: ReadonlyMap<string, CjkConnection>) {
  const { members, editor, prompt, mode, skills, maxCalls, concurrency } = request
  const authors = mode === 'single' ? members.slice(0, 1) : members
  const participants = mode === 'single' ? authors : [...authors, editor]
  const planned = participants.length + (mode === 'heming' ? authors.length : 0)
  if (!prompt.trim() || authors.length < (mode === 'single' ? 1 : 2) || authors.length > 12) {
    throw new Error('请填写任务，并检查作答成员数量。')
  }
  if (!Number.isInteger(maxCalls) || planned > maxCalls) {
    throw new Error(`本轮需要 ${planned} 次模型请求，超出调用上限。`)
  }
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 12) {
    throw new Error('并发数应为 1 至 12 的整数。')
  }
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
  return { authors, instructions, gateways }
}

function queuedStep(stage: CjkStep['stage'], member: CjkMember): CjkStep {
  return { stage, memberId: member.id, model: member.model, status: 'queued' }
}

export function createCollaboration(
  id: string,
  connections: ReadonlyMap<string, CjkConnection>,
  request: CjkRequest,
  onProgress: (run: CjkRun) => void
) {
  const config = structuredClone(request)
  const { authors, instructions, gateways } = prepare(config, connections)
  const { editor, mode, prompt } = config
  const drafts = authors.map((member) => queuedStep('draft', member))
  const state: CjkRun = { id, status: 'running', steps: [...drafts], calls: 0 }
  const active = new Map<string, AbortController>()
  let stopped = false
  const paused = new Set<string>()
  let execution: Promise<CjkRun> | undefined

  function publish() {
    onProgress(structuredClone(state))
  }

  function cancel(memberId?: string) {
    if (state.status !== 'running' || stopped) {
      return
    }
    let changed = false
    if (memberId === undefined) {
      stopped = true
    }
    for (const step of state.steps) {
      if (memberId !== undefined && step.memberId !== memberId) {
        continue
      }
      if (step.status === 'queued' || step.status === 'running') {
        step.status = 'cancelled'
        active.get(step.memberId)?.abort()
        changed = true
      }
    }
    if (changed) {
      publish()
    }
  }

  async function stage(steps: CjkStep[], assign: (index: number) => Assignment) {
    await forEachWithConcurrency(steps, config.concurrency, async (step, index) => {
      if (stopped || step.status === 'cancelled') {
        return
      }
      const participant = step.stage === 'final' ? editor : authors[index]
      const keyId = participant.keyId ?? 'default'
      if (paused.has(keyId) || state.calls >= config.maxCalls) {
        step.status = 'failed'
        step.error = paused.has(keyId)
          ? '此 Key 限流或鉴权失败，未发送排队中的请求。'
          : '已达到本轮请求上限。'
        publish()
        return
      }
      const controller = new AbortController()
      active.set(step.memberId, controller)
      try {
        const { messages, parse } = assign(index)
        step.status = 'running'
        state.calls++
        const pending = completeChat(gateways.get(keyId)!, step.model, messages, controller.signal)
        publish()
        const result = await pending
        if (controller.signal.aborted) {
          return
        }
        Object.assign(step, result)
        if (step.text && parse) {
          step.reviews = parse(step.text)
          if (!step.reviews) {
            step.error = '互审意见格式不完整或编号不匹配，已保留原始回复。'
          }
        }
        step.status = step.error ? 'failed' : 'completed'
      } catch (error) {
        if (controller.signal.aborted) {
          return
        }
        step.status = 'failed'
        step.error = '当前请求失败。'
        if (error instanceof GatewayError) {
          step.error = error.message
          step.requestId = error.requestId
          if (error.status === 429 || error.status === 401) {
            paused.add(keyId)
          }
        }
      } finally {
        active.delete(step.memberId)
        publish()
      }
    })
    return !stopped && steps.every((step) => step.status === 'completed')
  }

  async function execute() {
    const drafted = await stage(drafts, (i) => ({
      messages: draftMessages(instructions.get(authors[i].id)!, prompt)
    }))
    if (!drafted || mode === 'single') {
      return drafted ? drafts[0].text : undefined
    }
    const candidates = collectDrafts(drafts)
    const reviews: CjkStep[] = []
    if (mode === 'heming') {
      reviews.push(...authors.map((member) => queuedStep('review', member)))
      state.steps.push(...reviews)
      publish()
      const reviewed = await stage(reviews, (i) =>
        reviewAssignment(instructions.get(authors[i].id)!, prompt, candidates, authors[i])
      )
      if (!reviewed) {
        return undefined
      }
    }
    if (stopped) {
      return undefined
    }
    const final = queuedStep('final', editor)
    state.steps.push(final)
    publish()
    const delivered = await stage([final], () => ({
      messages: finalMessages(
        instructions.get(editor.id)!,
        prompt,
        candidates,
        reviews.flatMap((step) => step.reviews ?? [])
      )
    }))
    return delivered ? final.text : undefined
  }

  async function finish(): Promise<CjkRun> {
    const answer = await execute()
    if (stopped || state.steps.some((step) => step.status === 'cancelled')) {
      state.status = 'cancelled'
      state.error = '任务已取消，保留已完成的回复。已发出的请求可能计费。'
    } else if (!answer) {
      state.status = 'failed'
      state.error = '部分步骤未通过，已保留各步结果。本轮没有完整答案。'
    } else {
      state.status = 'completed'
      state.answer = answer
    }
    publish()
    return structuredClone(state)
  }

  function run(): Promise<CjkRun> {
    if (!execution) {
      execution = Promise.resolve().then(finish)
      publish()
    }
    return execution
  }
  return { run, cancel }
}
