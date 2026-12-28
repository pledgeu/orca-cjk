import { createHash } from 'node:crypto'
import type { CjkWorkspaceTool } from '#shared/orca-cjk'
import { isPlainRecord } from '#shared/validation/plain-record'
import type { prepareRepository } from './snapshot'
import { changes, snapshot } from './snapshot'
import type { ToolCall } from './stream'
import { executeTool, safeOutput } from './tools'
import type { ChatMessage } from '../gateway'
import { budgetHint } from './prompt'
import { createActivity } from './activity'
import { createFeedback, fitToolOutputs } from './feedback'
import { replayRegressions } from './regression'
import { probeBoundaries } from './probes'
import { createProgress, hasFailedTest } from './progress'
import { readReceipt, verifyProject } from './verification'

export type RepositoryProject = Awaited<ReturnType<typeof prepareRepository>>

export function finishTool(
  project: RepositoryProject,
  verified: RepositoryProject['files'],
  title: string
) {
  const edits = changes(project.files, verified).filter((path) => !path.startsWith('.deps/'))
  return {
    tool: {
      action: 'finish' as const,
      verified: true,
      title,
      writes: edits.slice(0, 100),
      log: `副本载入 ${project.files.size} 个文件，跳过 ${project.omitted} 项，变更 ${edits.length} 个文件。`
    },
    edits
  }
}

function parseArgs(raw: string) {
  try {
    const value: unknown = JSON.parse(raw)
    return isPlainRecord(value) ? value : {}
  } catch {
    return {}
  }
}

export function createRepositoryActions(project: RepositoryProject, signal: AbortSignal) {
  const { root } = project
  let verified: RepositoryProject['files'] | undefined
  const progress = createProgress(root)
  const activity = createActivity(project, signal)
  const history = new Map<string, number>()
  const feedback = createFeedback()
  let inspectionsAfterVerify = 0
  function reopen() {
    verified = undefined
    inspectionsAfterVerify = 0
  }
  let operations = 0
  let probed = false
  let replayed = false

  async function execute(call: ToolCall, tool: CjkWorkspaceTool) {
    const { name, arguments: raw } = call.function
    const args = parseArgs(raw)
    if (name === 'update_plan') {
      return progress.setPlan(call.id, args, tool)
    }
    const command = typeof args.command === 'string' ? args.command : ''
    const input = command || (typeof args.path === 'string' ? args.path : '')
    const check = name === 'verify'
    operations++
    if (name !== 'read_file' && name !== 'shell') {
      verified = undefined
      tool.verified = false
    }
    const result = check ? await verifyProject(project, command, signal) : undefined
    const data = result?.data ?? readReceipt(await executeTool(root, name, args, signal))
    const warning = result?.warning
    let acceptance = result?.acceptance
    let review: string | undefined
    if (result?.verified) {
      const paths = changes(project.files, result.verified).filter(
        (path) => !path.startsWith('.deps/')
      )
      const scope = safeOutput(
        `改动 ${paths.length} 项，前 20 项 ${paths.slice(0, 20).join(', ').slice(0, 800)}`,
        root
      )
      if (!probed && acceptance?.includes('unittest 交付测试')) {
        probed = true
        review = await probeBoundaries(project, result.verified, signal)
      }
      acceptance = [acceptance, scope, review].filter(Boolean).join('\n')
    }
    if (
      !replayed &&
      name === 'shell' &&
      data.exitCode === 0 &&
      !data.timedOut &&
      !data.truncated &&
      /\bunittest\s+discover\b/.test(command) &&
      /^Ran [1-9]\d* tests? in [\d.]+s\s+^OK\b/m.test([data.stdout, data.stderr].join('\n'))
    ) {
      acceptance = await replayRegressions(project, signal, () => {
        replayed = true
      })
    }
    const ok = data.exitCode === 0 && !data.timedOut && !warning
    if (result?.verified) {
      verified = result.verified
      tool.verified = true
    } else if (name === 'shell' && verified) {
      if (hasFailedTest(command, [data.stdout, data.stderr].join('\n'))) {
        reopen()
      }
      tool.verified = Boolean(await ready())
    }
    const output = [
      `exit ${data.exitCode}${data.timedOut ? ' (timeout)' : ''}${data.truncated ? ' (truncated)' : ''}`,
      data.stdout,
      data.stderr,
      acceptance,
      warning
    ]
      .filter(Boolean)
      .join('\n')
    const receipt = {
      id: call.id,
      name: safeOutput(name, root).slice(0, 64),
      input: safeOutput(input, root).slice(0, 2000),
      output: output.length > 3600 ? `${output.slice(0, 1400)}\n…\n${output.slice(-2100)}` : output,
      ok
    }
    tool.commands?.push(receipt)
    const content = JSON.stringify({
      ...data,
      warning,
      acceptance,
      verified: check ? ok : undefined
    })
    const stable = ok ? content : content.replace(/(Ran \d+ tests? in )[\d.]+s\b/g, '$1<s>')
    const digest = createHash('sha256')
      .update(JSON.stringify([name, args, stable]))
      .digest('hex')
    const strategy = progress.record(receipt, digest, !!verified, output)
    if (strategy) {
      receipt.output += `\n[调整建议] ${strategy}`
      return JSON.stringify({
        ...data,
        warning,
        acceptance,
        verified: check ? false : undefined,
        strategy
      })
    }
    if (check && ok) {
      return JSON.stringify({
        ...data,
        acceptance,
        verified: true,
        note: review?.includes('未触发断言')
          ? '当前版本已通过，检查抽查结果。如有实质测试缺口，补测并重新 verify，否则总结并说明局限。'
          : '验证通过。直接总结改动和实际结果。'
      })
    }
    if (name === 'read_file' || name === 'shell') {
      const seen = history.get(digest)
      if (seen && content.length > 1024) {
        return feedback.retain(
          JSON.stringify({
            operation: operations,
            exitCode: data.exitCode,
            timedOut: data.timedOut,
            truncated: data.truncated,
            repeated: true,
            note: `已重新执行。可见输出与第 ${seen} 次工具调用完全相同，请利用前文结果，按需缩小检查范围。`
          }),
          content
        )
      }
      if (ok && !acceptance) {
        const projected = feedback.project(JSON.stringify([name, input]), data, operations)
        if (projected) {
          return projected
        }
      }
      history.set(digest, operations)
    }
    return content
  }
  async function ready() {
    if (!verified) {
      return
    }
    if (changes(verified, (await snapshot(root, signal)).files).length) {
      verified = undefined
      return
    }
    return verified
  }
  async function batch(
    calls: ToolCall[],
    tool: CjkWorkspaceTool,
    messages: ChatMessage[],
    publish: () => Promise<boolean>,
    remaining: number
  ) {
    const before = verified
    const start = messages.length
    for (const call of calls) {
      signal.throwIfAborted()
      if (progress.blocked || !(await publish())) {
        break
      }
      const content = await execute(call, tool)
      messages.push({ role: 'tool', tool_call_id: call.id, content })
    }
    const replies = messages.slice(start)
    const view = fitToolOutputs(replies, feedback.materialize)
    if (view !== replies) {
      history.clear()
      feedback.forgetSources()
      messages.splice(start, replies.length, ...view)
    }
    tool.plan ??= progress.steps(!!verified)
    const budget = budgetHint(remaining, !!verified)
    if (
      before &&
      verified &&
      tool.commands?.every((c) => c.ok) &&
      (verified === before || !changes(before, verified).length)
    ) {
      inspectionsAfterVerify++
    } else {
      inspectionsAfterVerify = 0
    }
    const review =
      inspectionsAfterVerify >= 2
        ? '连续复查后已验证文件没有变化。对照原始要求和检查结果，现在直接总结，说明尚存风险。若有具体未解决的要求，仅调用 update_plan 写明缺口和下一步，随后可继续修改并重新验证。'
        : ''
    if (review) {
      tool.log = [tool.log, review].filter(Boolean).join('\n')
    }
    const assessment = await activity.inspect(tool, !!verified)
    const hint = [
      progress.guidance(!!verified),
      assessment,
      review,
      budget && `[请求预算] ${budget}`
    ]
      .filter(Boolean)
      .join('\n')
    const last = messages.at(-1)
    if (hint && last?.role === 'tool') {
      messages[messages.length - 1] = {
        ...last,
        content: `${last.content}\n${hint}`
      }
    }
  }
  return {
    batch,
    execute,
    ready,
    checkpoint: () =>
      [progress.describe(!!verified), activity.describe()].filter(Boolean).join('\n'),
    get stalled() {
      return activity.stalled
    },
    reopen,
    get reviewing() {
      return inspectionsAfterVerify >= 2 && !!verified
    },
    materialize: feedback.materialize,
    resetReferences: () => {
      history.clear()
      feedback.reset()
    },
    get verified() {
      return verified !== undefined
    },
    get blocked() {
      return progress.blocked
    }
  }
}
