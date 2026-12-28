import { rm } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import type { CjkConnection, CjkRequest, CjkRun, CjkWorkspaceTool } from '#shared/orca-cjk'
import { planCollaboration } from '../collaboration-plan'
import { draftMessages, memberInstructions } from '../collaboration-prompts'
import { createScheduler, type Progress } from '../collaboration-scheduler'
import { createRepositoryActions, finishTool, type RepositoryProject } from './actions'
import { repositoryInstructions, taskContext } from './prompt'
import { prepareRepository, saveRepository } from './snapshot'
import { ToolStream } from './stream'
import { safeOutput } from './tools'
import { compactContext } from './context'
import { toolDefinitions } from './definitions'

export function createRepositoryJob(
  id: string,
  connections: ReadonlyMap<string, CjkConnection>,
  request: CjkRequest,
  onProgress: Progress,
  folder: string
) {
  if (request.mode !== 'single') {
    throw new Error('代码任务仅支持单模型。')
  }
  const { state, config, gateways, authors, queue, drafts } = planCollaboration(id, connections, {
    ...request,
    stream: true
  })
  const scheduler = createScheduler(state, config, gateways, onProgress)
  const controller = new AbortController()
  const { signal } = controller
  const author = authors[0]
  state.workspace = true
  state.repository = true
  state.retryable = false
  let execution: Promise<CjkRun> | undefined

  function fail(code: string, message: string) {
    state.status = signal.aborted ? 'cancelled' : 'failed'
    state.errorCode = signal.aborted ? 'cancelled' : code
    state.error = signal.aborted ? '任务已停止。已发送的请求可能计费。' : message
  }
  async function work(project: RepositoryProject) {
    const actions = createRepositoryActions(project, signal)
    const system = memberInstructions(
      author,
      new Map(config.skills.map((skill) => [skill.id, skill])),
      repositoryInstructions
    )
    let messages = draftMessages(
      system,
      config.prompt + (await taskContext(project, config.prompt))
    )
    let step = drafts[0]
    async function deliver(answer: string | undefined, reason: string) {
      const verified = await actions.ready()
      if (!verified) {
        return fail('changed', '项目在验证后有变动，未保存副本。请重新验证。')
      }
      state.outputDirectory = await saveRepository(project, verified, signal)
      const { tool, edits } = finishTool(project, verified, reason)
      step.tool = { ...step.tool, ...tool }
      state.answer =
        answer ??
        `${reason}。已保存通过验证的副本，涉及 ${edits.length} 个文件。未生成模型总结，请查看执行记录。`
      state.status = 'completed'
      state.planned = state.attempted
    }
    let lastInput = 0
    let premature = 0
    let malformed = 0
    let truncated = false
    let retriedEmpty = false
    let recoveries = 0
    while (!scheduler.stopped && !scheduler.ledgerFailed) {
      const compacted = compactContext(
        messages,
        actions.checkpoint(),
        truncated,
        project.root,
        lastInput,
        actions.materialize,
        actions.stalled
      )
      if (compacted.removed) {
        messages = compacted.messages
        actions.resetReferences()
      }
      const summarizing = actions.verified
      const reviewing = actions.reviewing
      const definitions = reviewing
        ? toolDefinitions.filter((t) => t.function.name === 'update_plan')
        : toolDefinitions
      const response = new ToolStream()
      let answer: string | undefined
      let received = false
      await scheduler.stage([step], () => ({
        messages,
        native: { definitions, response },
        async receive(text, result) {
          received = true
          if (result.finishReason !== 'tool_calls') {
            messages.push({ role: 'assistant', content: text })
            if (result.finishReason === 'stop' && actions.verified) {
              answer = safeOutput(text, project.root)
              return answer
            }
            premature++
            messages.push({
              role: 'user',
              content: '尚未验证当前改动。请实际修改项目并调用 verify 运行测试，验证通过后再总结。'
            })
            return '等待实际改动和验证。'
          }
          premature = 0
          let turn: ReturnType<ToolStream['assistant']>
          try {
            turn = response.assistant(text)
          } catch {
            malformed++
            if (text.trim()) {
              messages.push({ role: 'assistant', content: safeOutput(text, project.root) })
            }
            messages.push({
              role: 'user',
              content:
                '上一条回复的工具调用格式不完整或参数无效，整批均未执行。请按工具定义重新发送合法 JSON，检查必填字符串及转义。'
            })
            step.tool = { action: 'invalid', title: '工具调用格式无效，已请求重试' }
            return '工具调用格式无效，已请求重试。'
          }
          if (reviewing) {
            actions.reopen()
            if (turn.tool_calls.some((c) => c.function.name !== 'update_plan')) {
              messages.push({
                role: 'user',
                content:
                  '复核阶段只接受计划。本批未执行，已恢复工具。请针对未完成的要求继续，之后重新验证。'
              })
              return '已恢复工具，等待新验证。'
            }
          }
          malformed = 0
          messages.push(turn)
          const tool: CjkWorkspaceTool = {
            action: 'repository',
            title: turn.tool_calls
              .map((call) => safeOutput(call.function.name, project.root))
              .join(' · ')
              .slice(0, 200),
            log: compacted.removed
              ? `已整理早期记录，减少 ${compacted.removed} 个字符。${actions.checkpoint()}`
              : undefined,
            commands: []
          }
          step.tool = tool
          await actions.batch(
            turn.tool_calls,
            tool,
            messages,
            scheduler.publish,
            config.maxCalls - state.attempted
          )
          return safeOutput(text, project.root) || tool.title
        }
      }))
      lastInput = step.usage?.input ?? 0
      if (scheduler.ledgerFailed) {
        break
      }
      if (signal.aborted) {
        return fail('cancelled', '任务已取消。')
      }
      if (step.status !== 'completed') {
        if (
          summarizing &&
          [
            'network',
            'timeout',
            'length',
            'rate_limit',
            'http',
            'empty_response',
            'upstream_unavailable'
          ].includes(step.errorCode ?? '')
        ) {
          return deliver(undefined, '验证后的总结请求未完成')
        }
        const empty = step.errorCode === 'empty_response' && !retriedEmpty
        const clipped = step.errorCode === 'length' && !truncated
        const transient =
          !received &&
          step.sent &&
          recoveries < 2 &&
          ['network', 'timeout', 'upstream_unavailable'].includes(step.errorCode ?? '')
        if ((!empty && !clipped && !transient) || state.attempted >= config.maxCalls) {
          return fail(step.errorCode ?? 'incomplete', step.error ?? '本次代码任务未完成。')
        }
        if (transient) {
          recoveries++
          step.tool = {
            action: 'repository',
            title: `网关中断，未执行本批操作。准备恢复（${recoveries}/2），之前的请求可能已计费。`
          }
          if (!(await scheduler.publish())) {
            break
          }
          await delay(1000 * recoveries, undefined, { signal })
          messages.push({
            role: 'user',
            content:
              '网关中断，上一批操作未执行。之前已执行的改动仍在。延续当前计划，分段处理，每次只完成一个可验证的子目标。'
          })
        } else {
          messages.push({
            role: 'user',
            content: empty
              ? '上一轮没有输出，也没有执行任何操作。继续当前任务，针对最近的失败实际修复，完成后验证。'
              : '上次输出被截断，整批未执行。请把工作拆小，优先用 edit_file，只处理一个子目标后再继续。'
          })
        }
        retriedEmpty ||= empty
        truncated = clipped
      } else {
        truncated = false
      }
      if (answer) {
        return deliver(answer, '检查通过，副本已保存并读回核对')
      }
      const exhausted = state.attempted >= config.maxCalls
      const stalled = actions.blocked || premature >= 3 || malformed >= 3
      if ((exhausted || stalled) && actions.verified) {
        return deliver(undefined, exhausted ? '模型请求次数已用尽' : '总结未能完成，已停止重复请求')
      }
      if (stalled) {
        return fail('invalid_action', '连续三次无法推进，已停止重复请求。请查看执行记录。')
      }
      if (exhausted) {
        return fail('budget', '已达到请求次数上限，未完成验证，未保存副本。')
      }
      step = queue('draft', author)
      state.planned = state.steps.length
    }
    fail('ledger', '无法记录步骤，已停止。')
  }
  async function execute() {
    let project: RepositoryProject | undefined
    try {
      if (!(await scheduler.publish())) {
        throw new Error('无法记录任务。')
      }
      project = await prepareRepository(folder, signal)
      await work(project)
    } catch (error) {
      const message =
        error instanceof Error && /^[\u4e00-\u9fff]/.test(error.message)
          ? error.message
          : '无法处理代码副本，请检查项目文件、Homebrew Python 3.12 和 Git。'
      fail('repository', message)
    } finally {
      if (project) {
        await rm(project.root, { recursive: true, force: true, maxRetries: 2 }).catch(() =>
          fail('cleanup', '临时副本未能清理，请检查本机临时目录。')
        )
      }
    }
    state.finishedAt = Date.now()
    if (!(await scheduler.publish())) {
      fail('ledger', '未能保存完整的运行记录。请检查输出目录。')
      await scheduler.publish()
    }
    return structuredClone(state)
  }
  function run() {
    execution ??= execute()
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
