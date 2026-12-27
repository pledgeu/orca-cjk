import { rm } from 'node:fs/promises'
import type { CjkWorkspaceTool } from '#shared/orca-cjk'
import { isPlainRecord } from '#shared/validation/plain-record'
import { changes, prepareRepository, snapshot } from './snapshot'
import type { ToolCall } from './stream'
import { executeTool, safeOutput } from './tools'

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

  async function execute(call: ToolCall, tool: CjkWorkspaceTool) {
    const { name, arguments: raw } = call.function
    const args = parseArgs(raw)
    const command = typeof args.command === 'string' ? args.command : ''
    const input = command || (typeof args.path === 'string' ? args.path : '')
    const check = name === 'verify'
    const clean = check ? await prepareRepository(root, signal, false) : undefined
    const before = clean?.files
    if (check || name === 'write_file' || name === 'edit_file') {
      verified = undefined
    }
    let content: string
    try {
      content = await executeTool(clean?.root ?? root, name, args, signal)
      if (clean && changes(clean.files, (await snapshot(clean.root, signal)).files).length) {
        content = JSON.stringify({
          exitCode: 1,
          stderr: '验证命令改写了交付文件。请在 shell 中完成修改，用 verify 做只读验证。'
        })
      }
    } finally {
      if (clean) {
        await rm(clean.root, { recursive: true, force: true, maxRetries: 2 })
      }
    }
    const data: unknown = JSON.parse(content)
    if (!isPlainRecord(data) || typeof data.exitCode !== 'number') {
      throw new Error('工具返回异常。')
    }
    let ok = data.exitCode === 0 && !data.timedOut
    let warning = ''
    if (before && ok) {
      const after = (await snapshot(root, signal)).files
      if (
        !/(?:^|&&|\n)\s*(?:[A-Z_]+=\S+\s+)*(?:python(?:3(?:\.12)?)?\s+(?!-V|--version|-h\b|--help)|(?:bash|sh)\s+\S+\.sh|pytest\b)/.test(
          command
        ) ||
        /\|\||;\s*(?:true|exit\s+0)\b/.test(command)
      ) {
        warning = '请使用 verify 执行项目测试或实际检查命令。'
      } else if (changes(before, after).length) {
        warning = '验证时项目文件发生变化，请确认并重新验证。'
      } else if (!changes(project.files, after).some((path) => !path.startsWith('.deps/'))) {
        warning = '尚未发现项目源码改动，请先修改文件。'
      }
      if (warning) {
        content = JSON.stringify({ ...data, warning })
        ok = false
      } else {
        verified = after
        tool.verified = true
        content = JSON.stringify({
          ...data,
          note: '验证通过。不要继续修改文件，请直接回复总结。'
        })
      }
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
    failures = ok ? 0 : previous === name + raw + content ? failures + 1 : 1
    previous = name + raw + content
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
