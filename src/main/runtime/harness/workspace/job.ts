import {
  minimumDocumentCalls,
  type CjkConnection,
  type CjkRequest,
  type CjkRun
} from '#shared/orca-cjk'
import { planCollaboration } from '../collaboration-plan'
import { draftMessages, memberInstructions } from '../collaboration-prompts'
import { createScheduler, type Progress } from '../collaboration-scheduler'
import type { ChatMessage } from '../gateway'
import { createDocumentActions } from './actions'
import { documentInstructions } from './commands'
import type { WorkspaceDocuments } from './documents'

export function createWorkspaceJob(
  id: string,
  connections: ReadonlyMap<string, CjkConnection>,
  request: CjkRequest,
  onProgress: Progress,
  documents: WorkspaceDocuments,
  history: ChatMessage[] = []
) {
  const minimum = minimumDocumentCalls(documents.names)
  if (request.mode !== 'single' || request.maxCalls < minimum) {
    throw new Error(`工作区文档任务需要单模型和至少 ${minimum} 次请求额度。`)
  }
  const { state, config, gateways, authors, queue, drafts } = planCollaboration(id, connections, {
    ...request,
    stream: false
  })
  const author = authors[0]
  const system = memberInstructions(
    author,
    new Map(config.skills.map((skill) => [skill.id, skill])),
    documentInstructions
  )
  const scheduler = createScheduler(state, config, gateways, onProgress)
  const controller = new AbortController()
  const actions = createDocumentActions(documents, controller.signal)
  let execution: Promise<CjkRun> | undefined
  state.workspace = true
  state.retryable = false
  state.planned = minimum

  function fail(code: string, reason: string) {
    state.status = controller.signal.aborted ? 'cancelled' : 'failed'
    state.errorCode = controller.signal.aborted ? 'cancelled' : code
    state.error = controller.signal.aborted ? '任务已取消。已发出的请求可能计费。' : reason
  }

  async function execute() {
    let step = drafts[0]
    while (!scheduler.stopped && !scheduler.ledgerFailed) {
      await scheduler.stage([step], () => ({
        messages: draftMessages(
          system,
          actions.input(config.prompt, config.maxCalls - state.attempted),
          history
        ),
        receive: (text) =>
          actions.receive(text, (tool) => {
            step.tool = tool
          })
      }))
      if (
        scheduler.ledgerFailed ||
        scheduler.stopped ||
        step.status !== 'completed' ||
        actions.decision ||
        actions.blocked
      ) {
        break
      }
      if (state.attempted >= config.maxCalls) {
        break
      }
      step = queue('draft', author)
      state.planned = Math.max(state.planned, state.steps.length)
    }
    const outcome = actions.decision
    if (scheduler.ledgerFailed) {
      fail('ledger', '无法保存运行记录，已停止执行。')
    } else if (scheduler.stopped || step.status !== 'completed') {
      fail(step.errorCode ?? 'incomplete', step.error ?? '任务未完成。')
    } else if (actions.blocked) {
      fail(
        'invalid_action',
        '模型连续两次重复了相同的无效操作，已停止重复请求，未保存文件。请查看步骤详情。'
      )
    } else if (!outcome) {
      fail('budget', '已达到本轮请求上限，未完成复核，没有保存文件。')
    } else if (outcome.action === 'stop') {
      fail('missing_input', outcome.summary)
    } else {
      try {
        if (outcome.action === 'finish') {
          state.outputDirectory = await actions.save(controller.signal)
        }
        state.status = 'completed'
        state.planned = state.attempted
        state.answer = outcome.summary
      } catch {
        fail('write', '无法确认文件已保存，请检查目录及写入权限。')
      }
    }
    state.finishedAt = Date.now()
    await scheduler.publish()
    if (scheduler.ledgerFailed && state.errorCode !== 'ledger') {
      fail('ledger', '未能保存完整的运行记录。请检查输出目录。')
      await scheduler.publish()
    }
    return structuredClone(state)
  }
  function run() {
    execution ??= scheduler.publish().then(execute)
    return execution
  }
  function cancel(memberId?: string) {
    if (state.status === 'running' && (memberId === undefined || memberId === author.id)) {
      controller.abort()
      scheduler.cancel()
    }
  }
  return { run, cancel }
}
