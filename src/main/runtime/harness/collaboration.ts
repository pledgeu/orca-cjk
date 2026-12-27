import type { ChatMessage } from './gateway'
import type { CjkConnection, CjkRequest, CjkRun, CjkStep } from '#shared/orca-cjk'
import { planCollaboration, type Resume, type Retry } from './collaboration-plan'
import {
  collectDrafts,
  draftMessages,
  finalMessages,
  reviewAssignment
} from './collaboration-prompts'
import { createScheduler, type Progress } from './collaboration-scheduler'

export function createCollaboration(
  id: string,
  connections: ReadonlyMap<string, CjkConnection>,
  request: CjkRequest,
  onProgress: Progress,
  retry?: Retry,
  history?: ChatMessage[]
) {
  return job(id, connections, request, onProgress, retry, history)
}

export function createJudgeRotation(
  id: string,
  connections: ReadonlyMap<string, CjkConnection>,
  request: CjkRequest,
  onProgress: Progress,
  source: CjkRun
) {
  return job(id, connections, request, onProgress, { source, rotate: true })
}

function job(
  id: string,
  connections: ReadonlyMap<string, CjkConnection>,
  request: CjkRequest,
  onProgress: Progress,
  resume?: Resume,
  history?: ChatMessage[]
) {
  const { config, state, authors, instructions, gateways, required, drafts, retry, repair, queue } =
    planCollaboration(id, connections, request, resume)
  const { editor, mode, prompt } = config
  const scheduler = createScheduler(state, config, gateways, onProgress)
  let execution: Promise<CjkRun> | undefined
  let candidates: ReturnType<typeof collectDrafts> | undefined

  function queueReviews() {
    const available = authors.filter((_, i) => drafts[i].status === 'completed')
    if (available.length < 2) {
      return
    }
    for (const [index, member] of available.entries()) {
      if (config.reviewStyle !== 'per-draft') {
        queue('review', member)
        continue
      }
      const count = Math.min(config.reviewersPerDraft ?? 1, available.length - 1)
      for (let n = 1; n <= count; n++) {
        const peer = available[(index + n) % available.length]
        queue('review', member, [peer.id])
      }
    }
  }

  function assign(step: CjkStep) {
    const system = instructions.get(step.memberId)!
    if (step.stage === 'draft') {
      return { messages: draftMessages(system, prompt, history) }
    }
    candidates ??= collectDrafts(drafts)
    if (step.stage === 'review') {
      const reviewer = authors.find((member) => member.id === step.memberId)!
      const assignment = reviewAssignment(system, prompt, candidates, reviewer, step.targetIds)
      step.targetIds = assignment.targetIds
      return assignment
    }
    const reviews = state.steps.flatMap((item) =>
      item.status === 'completed' ? (item.reviews ?? []) : []
    )
    const missing = state.steps
      .filter((item) => item.stage !== 'final' && item.status !== 'completed')
      .map((item) => {
        const index = authors.findIndex((author) => author.id === item.memberId)
        return `缺少第 ${index + 1} 位成员的${item.stage === 'draft' ? '回答' : '评审'}`
      })
    return { messages: finalMessages(system, prompt, candidates, reviews, [...new Set(missing)]) }
  }

  function ready() {
    return (
      !scheduler.stopped &&
      !scheduler.ledgerFailed &&
      drafts.some((step) => step.status === 'completed') &&
      state.steps.every((step) => step.status === 'completed' || !required.has(step.memberId))
    )
  }

  async function execute(): Promise<CjkStep | undefined> {
    if (retry) {
      await scheduler.stage([retry], assign)
      if (!repair || retry.status !== 'completed') {
        return retry
      }
    } else if (!resume) {
      await scheduler.stage(drafts, assign)
      if (mode === 'single') {
        return drafts[0]
      }
      if (mode === 'heming' && ready()) {
        queueReviews()
        await scheduler.publish()
        await scheduler.stage(
          state.steps.filter((step) => step.stage === 'review'),
          assign
        )
      }
    }
    if (!ready()) {
      return
    }
    const final = queue('final', editor)
    await scheduler.publish()
    await scheduler.stage([final], assign)
    return final
  }

  async function finish(): Promise<CjkRun> {
    const result = await execute()
    state.finishedAt = Date.now()
    if (scheduler.ledgerFailed) {
      state.status = 'failed'
      state.errorCode = 'ledger'
      state.error = '无法保存运行记录，已停止发出新请求。'
    } else if (
      scheduler.stopped ||
      result?.status === 'cancelled' ||
      drafts.every((step) => step.status === 'cancelled') ||
      (!result &&
        state.steps.some((step) => step.status === 'cancelled' && required.has(step.memberId)))
    ) {
      state.status = 'cancelled'
      state.errorCode = 'cancelled'
      state.error = '任务已取消，保留已完成的回复。已发出的请求可能计费。'
    } else if (result?.status !== 'completed') {
      state.status = 'failed'
      state.errorCode = 'incomplete'
      state.error = '部分步骤未通过，已保留各步结果。本轮没有完整答案。'
    } else {
      state.status = 'completed'
      if (result.stage === 'final' || mode === 'single') {
        state.answer = result.text
      }
    }
    const saved = await scheduler.publish()
    if (!saved && state.errorCode !== 'ledger') {
      state.status = 'failed'
      state.errorCode = 'ledger'
      state.error = '未能保存完整的运行结果。已发出的请求可能计费。'
      await scheduler.publish()
    }
    return structuredClone(state)
  }

  function run(): Promise<CjkRun> {
    if (!execution) {
      const task = Promise.withResolvers<CjkRun>()
      execution = task.promise
      void scheduler.publish().then(finish).then(task.resolve, task.reject)
    }
    return execution
  }
  return { run, cancel: scheduler.cancel }
}
