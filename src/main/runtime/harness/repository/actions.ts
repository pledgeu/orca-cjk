import { createHash } from 'node:crypto'
import type { CjkWorkspaceTool } from '#shared/orca-cjk'
import { isPlainRecord } from '#shared/validation/plain-record'
import type { prepareRepository } from './snapshot'
import { changes, snapshot } from './snapshot'
import type { ToolCall } from './stream'
import { executeTool, safeOutput } from './tools'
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
  let previous = ''
  let failures = 0
  const history = new Map<string, number>()
  let operations = 0

  async function execute(call: ToolCall, tool: CjkWorkspaceTool) {
    const { name, arguments: raw } = call.function
    const args = parseArgs(raw)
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
    const ok = data.exitCode === 0 && !data.timedOut && !warning
    if (result?.verified) {
      verified = result.verified
      tool.verified = true
    } else if (name === 'shell' && verified) {
      tool.verified = Boolean(await ready())
    }
    const output = [
      `exit ${data.exitCode}${data.timedOut ? ' (timeout)' : ''}${data.truncated ? ' (truncated)' : ''}`,
      data.stdout,
      data.stderr,
      warning
    ]
      .filter(Boolean)
      .join('\n')
    tool.commands?.push({
      id: call.id,
      name: safeOutput(name, root).slice(0, 64),
      input: safeOutput(input, root).slice(0, 2000),
      output: output.length > 3600 ? `${output.slice(0, 1400)}\n…\n${output.slice(-2100)}` : output,
      ok
    })
    const content = JSON.stringify({ ...data, warning, verified: check ? ok : undefined })
    const digest = createHash('sha256')
      .update(JSON.stringify([name, args, content]))
      .digest('hex')
    failures = ok ? 0 : previous === digest ? failures + 1 : 1
    previous = digest
    if (check && ok) {
      return JSON.stringify({
        ...data,
        verified: true,
        note: '已通过验证。请直接总结改动和实际结果，系统将在文件核对一致后另存。'
      })
    }
    if (name === 'read_file' || name === 'shell') {
      const seen = history.get(digest)
      if (seen && content.length > 1024) {
        return JSON.stringify({
          exitCode: data.exitCode,
          timedOut: data.timedOut,
          truncated: data.truncated,
          repeated: true,
          note: `已重新执行。可见输出与第 ${seen} 次工具调用完全相同，请利用前文结果，按需缩小检查范围。`
        })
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
  return {
    execute,
    ready,
    get verified() {
      return verified !== undefined
    },
    get blocked() {
      return failures >= 3
    }
  }
}
