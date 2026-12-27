import { rm } from 'node:fs/promises'
import type { CjkConnection, CjkRequest, CjkRun, CjkWorkspaceTool } from '#shared/orca-cjk'
import { planCollaboration } from '../collaboration-plan'
import { draftMessages, memberInstructions } from '../collaboration-prompts'
import { createScheduler, type Progress } from '../collaboration-scheduler'
import { createRepositoryActions, finishTool, type RepositoryProject } from './actions'
import { budgetHint, repositoryInstructions } from './prompt'
import { prepareRepository, saveRepository } from './snapshot'
import { ToolStream } from './stream'
import { safeOutput, toolDefinitions } from './tools'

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
    const messages = draftMessages(system, config.prompt)
    let step = drafts[0]
    let premature = 0
    let malformed = 0
    while (!scheduler.stopped && !scheduler.ledgerFailed) {
      const response = new ToolStream()
      let answer: string | undefined
      await scheduler.stage([step], () => ({
        messages,
        native: { definitions: toolDefinitions, response },
        async receive(text, result) {
          if (result.finishReason !== 'tool_calls') {
            messages.push({ role: 'assistant', content: text })
            const ready = result.finishReason === 'stop' ? await actions.ready() : undefined
            if (ready) {
              const { tool } = finishTool(project, ready, '检查命令退出码为 0')
              step.tool = tool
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
                '上一条回复的工具调用格式不完整或参数不是合法 JSON，未执行。请重新完整地调用工具；写入大文件时确保 JSON 字符串正确转义。'
            })
            step.tool = { action: 'invalid', title: '工具调用格式无效，已请求重试' }
            return '工具调用格式无效，已请求重试。'
          }
          malformed = 0
          messages.push(turn)
          const tool: CjkWorkspaceTool = {
            action: 'repository',
            title: turn.tool_calls
              .map((call) => safeOutput(call.function.name, project.root))
              .join(' · ')
              .slice(0, 200),
            commands: []
          }
          step.tool = tool
          for (const call of turn.tool_calls) {
            signal.throwIfAborted()
            if (actions.blocked || !(await scheduler.publish())) {
              break
            }
            const content = await actions.execute(call, tool)
            messages.push({ role: 'tool', tool_call_id: call.id, content })
          }
          const remaining = config.maxCalls - state.attempted
          const hint = budgetHint(remaining, actions.verified)
          const last = messages.at(-1)
          if (hint && last?.role === 'tool') {
            messages[messages.length - 1] = {
              ...last,
              content: `${last.content}\n[请求预算] ${hint}`
            }
          }
          return safeOutput(text, project.root) || tool.title
        }
      }))
      if (scheduler.ledgerFailed) {
        break
      }
      if (signal.aborted || step.status !== 'completed') {
        return fail(step.errorCode ?? 'incomplete', step.error ?? '本次代码任务未完成。')
      }
      if (answer) {
        const verified = await actions.ready()
        if (!verified) {
          return fail('changed', '项目在验证后有变动，请重新运行。')
        }
        state.outputDirectory = await saveRepository(project, verified, signal)
        state.answer = answer
        state.status = 'completed'
        state.planned = state.attempted
        return
      }
      if (actions.blocked || premature >= 3 || malformed >= 3) {
        return fail('invalid_action', '连续三次无法推进，已停止重复请求。请查看执行记录。')
      }
      if (state.attempted >= config.maxCalls) {
        const verified = await actions.ready()
        if (verified) {
          const { tool, edits } = finishTool(
            project,
            verified,
            '请求额度用尽，已保存通过验证的改动'
          )
          step.tool = { ...step.tool, ...tool }
          state.outputDirectory = await saveRepository(project, verified, signal)
          state.answer = `已在请求额度内修改 ${edits.length} 个文件并通过验证（未生成文字总结）。`
          state.status = 'completed'
          state.planned = state.attempted
          return
        }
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
