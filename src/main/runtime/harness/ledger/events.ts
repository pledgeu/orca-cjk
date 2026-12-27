import type { CjkRun, CjkRunSummary, CjkStep } from '#shared/orca-cjk'

type LedgerEvent = {
  ts: number
  kinds: string[]
  state: Omit<CjkRun, 'steps'>
  changes: CjkStep[]
}

function changeKind(step: CjkStep, previous?: CjkStep): string {
  if (step.status === 'running') {
    if (!step.sent) {
      return 'budget.reserved'
    }
    return previous?.sent ? 'step.receipt' : 'step.dispatched'
  }
  return step.status === 'completed' ? 'step.verified' : `step.${step.status}`
}

function persistedStep(step: CjkStep, keep: boolean): CjkStep {
  if (keep && step.status !== 'running') {
    return step
  }
  const { text: _text, reviews: _reviews, tool: _tool, ...meta } = step
  return meta
}

export function withoutBodies(run: CjkRun): CjkRun {
  const {
    prompt: _prompt,
    answer: _answer,
    outputDirectory: _directory,
    workspaceId: _workspaceId,
    ...meta
  } = run
  const config = run.snapshot
  return {
    ...meta,
    error: run.workspace && run.errorCode === 'missing_input' ? '需要补充资料。' : run.error,
    retryable: false,
    steps: run.steps.map((s) => persistedStep(s, false)),
    snapshot: config
      ? {
          ...config,
          saveBodies: false,
          editor: { ...config.editor, role: '' },
          members: config.members.map((m) => ({ ...m, role: '' }))
        }
      : undefined
  }
}

export function eventFor(run: CjkRun, previous?: CjkRun): LedgerEvent | null {
  const persisted = run.snapshot?.saveBodies === false ? withoutBodies(run) : run
  const { steps, ...state } = persisted
  const kinds = new Set<string>()
  if (!previous) {
    kinds.add('run.started')
  }
  if (state.status === 'interrupted') {
    kinds.add('run.interrupted')
  } else if (state.status !== 'running') {
    kinds.add('run.finished')
  }
  const changes: CjkStep[] = []
  for (const step of steps) {
    const old = previous?.steps[step.seq - 1]
    if (
      old &&
      old.status === step.status &&
      old.sent === step.sent &&
      old.requestId === step.requestId
    ) {
      if (run.repository && step.tool?.action === 'finish' && old.tool?.action !== 'finish') {
        changes.push(step)
        kinds.add('repository.saved')
      }
      continue
    }
    kinds.add(changeKind(step, old))
    if (step.sent && step.status !== 'running') {
      kinds.add('budget.settled')
      if (step.text !== undefined) {
        kinds.add('step.responded')
      }
    }
    changes.push(persistedStep(step, true))
  }
  if (!kinds.size) {
    return null
  }
  if (previous) {
    delete state.snapshot
    delete state.prompt
  }
  return { ts: Date.now(), state, kinds: [...kinds], changes }
}

export function foldEvent(previous: CjkRun | undefined, event: LedgerEvent): CjkRun {
  const { state, changes } = event
  if (previous && (previous.id !== state.id || previous.seq >= state.seq)) {
    throw new Error('运行记录顺序异常。')
  }
  const steps = previous?.steps.slice() ?? []
  for (const step of changes) {
    if (!Number.isInteger(step.seq) || step.seq < 1 || step.seq > steps.length + 1) {
      throw new Error('步骤序号异常。')
    }
    steps[step.seq - 1] = step
  }
  return { prompt: previous?.prompt, snapshot: previous?.snapshot, ...state, steps }
}

export function readEvents(id: string, text: string): CjkRun {
  let result: CjkRun | undefined
  // The final line is only committed once the full JSON and its newline have reached disk.
  const lines = text.split('\n')
  lines.pop()
  for (const line of lines) {
    const event: LedgerEvent = JSON.parse(line)
    if (
      event.state?.id !== id ||
      !Number.isSafeInteger(event.state.seq) ||
      !Array.isArray(event.changes)
    ) {
      throw new Error('运行记录不完整。')
    }
    result = foldEvent(result, event)
  }
  if (!result) {
    throw new Error('未找到完整的运行记录。')
  }
  return result
}

export function markInterrupted(run: CjkRun): CjkRun {
  const finishedAt = Date.now()
  return {
    ...run,
    seq: run.seq + 1,
    status: 'interrupted',
    finishedAt,
    errorCode: 'interrupted',
    error: '上次运行已中断，未自动重发任何请求。',
    steps: run.steps.map((s): CjkStep => {
      if (s.status === 'queued' || (s.status === 'running' && !s.sent)) {
        return {
          ...s,
          status: 'blocked',
          finishedAt,
          errorCode: 'interrupted',
          error: '运行中断，未发送。'
        }
      }
      if (s.status !== 'running') {
        return s
      }
      return {
        ...s,
        status: 'unknown',
        billed: 'unknown',
        finishedAt,
        errorCode: 'interrupted',
        error: '运行中断，无法确认请求结果及费用。'
      }
    })
  }
}

export function summarizeRun(run: CjkRun): CjkRunSummary {
  const sent = run.steps.filter((s) => s.sent && !s.reused)
  const usage =
    sent.length && sent.every((s) => s.usage?.total !== undefined)
      ? {
          total: sent.reduce((n, s) => n + (s.usage?.total ?? 0), 0),
          input: sent.every((s) => s.usage?.input !== undefined)
            ? sent.reduce((n, s) => n + (s.usage?.input ?? 0), 0)
            : undefined,
          output: sent.every((s) => s.usage?.output !== undefined)
            ? sent.reduce((n, s) => n + (s.usage?.output ?? 0), 0)
            : undefined
        }
      : undefined
  return {
    id: run.id,
    createdAt: run.startedAt,
    workspaceId: run.workspaceId,
    parentId: run.parentId,
    mode: run.mode,
    status: run.status,
    callsAttempted: run.attempted,
    memberCount: run.workspace ? 1 : run.steps.filter((s) => s.stage === 'draft').length,
    pinned: !!run.pinned,
    usage,
    costEstimate: run.costEstimate,
    currency: run.currency,
    preview: (run.prompt ?? '').slice(0, 80),
    unknownCharges: run.steps.filter((s) => !s.reused && s.billed === 'unknown').length
  }
}
