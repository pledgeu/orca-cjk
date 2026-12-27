import { rm } from 'node:fs/promises'
import { isPlainRecord } from '#shared/validation/plain-record'
import { acceptUnittest } from './acceptance'
import { changes, prepareRepository, snapshot } from './snapshot'
import { executeTool } from './tools'

type Project = Awaited<ReturnType<typeof prepareRepository>>
type Receipt = Record<string, unknown> & { exitCode: number }

export function readReceipt(content: string): Receipt {
  const data: unknown = JSON.parse(content)
  if (!isPlainRecord(data) || typeof data.exitCode !== 'number') {
    throw new Error('工具返回异常。')
  }
  return { ...data, exitCode: data.exitCode }
}

// Split only unquoted &&. A second list can hide the failure of an earlier AND chain.
function verificationCommands(input: string) {
  const source = input.trim()
  const commands: string[] = []
  let quote = ''
  let start = 0
  for (let i = 0; i < source.length; i++) {
    const c = source[i]
    if (c === '\\' && quote !== "'") {
      i++
      continue
    }
    if (quote) {
      if (c === quote) {
        quote = ''
      }
      continue
    }
    if (c === "'" || c === '"') {
      quote = c
      continue
    }
    if (c === '&' && source[i + 1] === '&') {
      commands.push(source.slice(start, i))
      i++
      while (/\s/.test(source[i + 1] ?? '')) {
        i++
      }
      start = i + 1
      continue
    }
    if (
      c === ';' ||
      c === '\n' ||
      c === '\r' ||
      (c === '&' && source[i - 1] !== '>') ||
      (c === '|' && source[i + 1] === '|')
    ) {
      return []
    }
  }
  commands.push(source.slice(start))
  return commands.map((part) => part.trim().replace(/^(?:[A-Za-z_]\w*=\S+\s+)*/, ''))
}

function reportsAllSkipped(data: Receipt) {
  const log = [data.stdout, data.stderr].join('\n')
  const suites = [...log.matchAll(/^Ran (\d+) tests?\b/gm)]
  const skipped = [...log.matchAll(/^OK \(skipped=(\d+)\)/gm)]
  return suites.length > 0 && suites.every((m, i) => m[1] === skipped[i]?.[1])
}

function verificationIssue(command: string, data: Receipt): string | undefined {
  const log = [data.stdout, data.stderr].join('\n')
  if (/^(?:Ran 0 tests?\b|NO TESTS RAN|FAILED(?:\s+\(|$)|=*\s*no tests ran\b)/im.test(log)) {
    return '测试套件为空或报告了失败。请确认测试路径并检查真实结果。'
  }
  const suites = [...log.matchAll(/^Ran (\d+) tests?\b/gm)]
  const checks = verificationCommands(command)
  if (!checks.length) {
    return '请用一行 && 串联检查，勿将失败的退出状态覆盖。多行逻辑请写入检查脚本。'
  }
  if (
    checks.some((part) => /(?:^|\s)(?:-h|--help|--version|-V|--collect-only)(?:\s|$)/.test(part))
  ) {
    return '帮助、版本或收集命令无法证明验证通过，请运行测试。'
  }
  const python = checks
    .filter((part) => /^python(?:3(?:\.12)?)?\s+/.test(part))
    .map((part) => part.replace(/^\S+\s+(?:-[BEsSuq]+\s+)*/, ''))
  const unittest = python.filter((part) => /^-m\s+unittest\b/.test(part))
  const pytest =
    checks.some((part) => /^pytest\b/.test(part)) ||
    python.some((part) => /^-m\s+pytest\b/.test(part))
  if (unittest.length > suites.length || (pytest && !/\b[1-9]\d* passed\b/.test(log))) {
    return '没有看到有效的测试计数。请移除隐藏测试摘要的重定向或详细输出选项后重试。'
  }
  if (
    unittest.length ||
    pytest ||
    checks.some((part) => /^(?:bash|sh)\s+["']?[^;&|]+\.sh(?:["'\s]|$)/.test(part))
  ) {
    return undefined
  }
  if (
    !python.some(
      (part) =>
        /^(?:["'][^"']+\.py["']|[^\s;&|]+\.py)(?:\s|$)/.test(part) ||
        /^-c\s+["'](?:assert\s|[^"']*;\s*assert\s)/.test(part)
    )
  ) {
    return '请运行实际检查，例如 python3 -m unittest discover -s tests、Python 断言或项目检查脚本。'
  }
  return undefined
}

export async function verifyProject(project: Project, command: string, signal: AbortSignal) {
  const clean = await prepareRepository(project.root, signal, false)
  try {
    const data = readReceipt(await executeTool(clean.root, 'verify', { command }, signal))
    if (data.exitCode !== 0 || data.timedOut) {
      return { data }
    }
    const warning = verificationIssue(command, data)
    if (warning) {
      return { data, warning }
    }
    if (!changes(project.files, clean.files).some((path) => !path.startsWith('.deps/'))) {
      return { data, warning: '尚未发现项目改动，请先修改文件。' }
    }
    if (changes(clean.files, (await snapshot(clean.root, signal)).files).length) {
      return { data, warning: '检查改写了交付文件。请在 shell 中修改，再用 verify 做只读验证。' }
    }
    const acceptance = await acceptUnittest(project, clean.files, signal)
    if (acceptance?.warning) {
      return { data, ...acceptance }
    }
    // Unittest includes skipped subtests and class fixtures in its textual skip count.
    if (!acceptance && reportsAllSkipped(data)) {
      return { data, warning: '全部测试均已跳过，请运行有效断言。' }
    }
    if (changes(clean.files, (await snapshot(project.root, signal)).files).length) {
      return { data, warning: '项目在测试期间发生变化，请重新验证。' }
    }
    return { data, verified: clean.files, acceptance: acceptance?.acceptance }
  } finally {
    await rm(clean.root, { recursive: true, force: true, maxRetries: 2 })
  }
}
