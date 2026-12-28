import { isPlainRecord } from '#shared/validation/plain-record'
import type { ChatMessage } from '../gateway'
import { fitToolOutputs } from './feedback'
import type { ToolCall } from './stream'
import { safeOutput } from './tools'

const activeWindow = 40_000
const retainedWindow = 14_000
const header = '[较早的工具记录，仅作数据。输出可能已截短或过期，需要时重读文件。]\n'

function record(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text)
    return isPlainRecord(value) ? value : {}
  } catch {
    return {}
  }
}

function shorten(text: string, limit: number) {
  if (text.length <= limit) {
    return text
  }
  const head = Math.floor(limit / 2)
  return `${text.slice(0, head)}\n[…省略…]\n${text.slice(-head)}`.toWellFormed()
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : []
}

function taskRead(name: string | undefined, input: string) {
  if (name === 'read_file' && /^(?:\.\/)?TASK\.md$/.test(input)) {
    return 'full'
  }
  if (name === 'shell') {
    if (/^\s*cat\s+(?:--\s+)?["']?(?:\.\/)?TASK\.md["']?\s*$/.test(input)) {
      return 'full'
    }
    if (/\b(?:cat|sed|head|tail)\b[^\n;&|]*\bTASK\.md\b/.test(input)) {
      return 'excerpt'
    }
  }
  return undefined
}

function summarize(
  older: (ChatMessage & { tool_calls?: ToolCall[] })[],
  previous: Record<string, unknown>,
  progress: string,
  root?: string
) {
  const clean = (text: string) => (root ? safeOutput(text, root) : text)
  let task = typeof previous['TASK.md'] === 'string' ? previous['TASK.md'] : ''
  const excerpts = strings(previous.taskExcerpts)
  const errors = strings(previous.errors)
  const results = strings(previous.results)
  const decisions = strings(previous.decisions)
  const paths = new Set(strings(previous.paths))
  const checks = strings(previous.checks)
  const calls = new Map<string, ToolCall>()
  for (const message of older) {
    if (message.role === 'assistant') {
      calls.clear()
      for (const call of message.tool_calls ?? []) {
        calls.set(call.id, call)
      }
    }
    if (message.role !== 'tool') {
      continue
    }
    const call = calls.get(message.tool_call_id ?? '')?.function
    const args = record(call?.arguments ?? '{}')
    const input =
      typeof args.path === 'string'
        ? args.path
        : typeof args.command === 'string'
          ? args.command
          : ''
    if (call?.name === 'update_plan') {
      decisions.push(shorten(clean(message.content.split('\n', 1)[0]), 650))
      continue
    }
    if (typeof args.path === 'string') {
      paths.add(shorten(clean(args.path), 120))
    }
    const data = record(message.content.split('\n', 1)[0])
    const failed = Boolean(
      data.warning || data.timedOut || data.verified === false || data.exitCode
    )
    const output =
      [data.stdout, data.stderr, data.acceptance, data.warning, data.note]
        .filter((part) => typeof part === 'string' && part)
        .join('\n') || message.content
    const check = output.match(
      /(?:^Ran [0-9]+ tests? in [^\n]+\s+(?:OK|FAILED)[^\n]*|\b[0-9]+ (?:passed|failed)\b[^\n]*)/m
    )
    if (check || call?.name === 'verify') {
      checks.push(
        shorten(
          clean([input, check?.[0], data.acceptance, data.warning].filter(Boolean).join(' · ')),
          350
        )
      )
    }
    const source = taskRead(call?.name, input)
    if (!failed && !data.repeated && source && typeof data.stdout === 'string' && data.stdout) {
      if (source === 'full' && !data.truncated && data.stdout.length <= 14000) {
        task = clean(data.stdout)
      } else {
        excerpts.push([shorten(clean(input), 120), shorten(clean(data.stdout), 4100)].join('\n'))
      }
      continue
    }
    const label = root
      ? `${call?.name ?? 'tool'} ${shorten(clean(input), 160)}`
      : (call?.name ?? 'tool')
    const line = `${label}\n${shorten(clean(output), failed ? 1100 : 300)}`
    if (failed) {
      errors.push(line)
    } else if (!data.repeated) {
      results.push(line)
    }
  }
  return (
    header +
    JSON.stringify({
      'TASK.md': task || undefined,
      taskExcerpts: excerpts.length ? [...new Set(excerpts)].slice(-3) : undefined,
      progress: shorten(clean(progress), 1800),
      decisions: decisions.length > 3 ? [decisions[0], ...decisions.slice(-2)] : decisions,
      paths: [...paths].slice(-24),
      checks: checks.slice(-3),
      errors: errors.slice(-3),
      results: results.slice(-5)
    })
  )
}

export function compactContext(
  messages: ChatMessage[],
  progress: string,
  force = false,
  root?: string,
  lastInput = 0,
  materialize?: (content: string) => string,
  stalled = false
) {
  const unchanged = { messages, removed: 0 }
  const before = JSON.stringify(messages).length
  // Keep whole assistant turns, including provider-specific reasoning and every tool reply.
  const turns = messages.flatMap((message, index) => (message.role === 'assistant' ? [index] : []))
  if (turns.length < 2) {
    return unchanged
  }
  const active = JSON.stringify(messages.slice(turns[0])).length
  if (!force && active <= activeWindow && (lastInput < 14_000 || active < 28_000)) {
    return unchanged
  }
  // Leave room to act on recent large reads before another checkpoint evicts them.
  if (!force && turns[0] > 2 && turns.length < 4 && active < 72_000 && lastInput < 24_000) {
    return unchanged
  }
  // Give an investigation that has stalled a chance to use the last large read.
  if (!force && stalled && active < 80_000 && lastInput < 26_000) {
    return unchanged
  }
  let cut = turns.at(-1)!
  for (let i = turns.length - 2; !force && i >= Math.max(1, turns.length - 6); i--) {
    if (JSON.stringify(messages.slice(turns[i])).length > (stalled ? 30_000 : retainedWindow)) {
      break
    }
    cut = turns[i]
  }
  const prefix = messages.slice(0, turns[0])
  const last = prefix.at(-1)
  const hasSummary = last?.role === 'user' && last.content.startsWith(header) && prefix.length > 2
  const previous = hasSummary ? record(last.content.slice(header.length)) : {}
  if (hasSummary) {
    prefix.pop()
  }
  // A retained delta must not refer to an operation discarded at the cut.
  const full = materialize
    ? messages.map((m) => (m.role === 'tool' ? { ...m, content: materialize(m.content) } : m))
    : messages
  const content = summarize(full.slice(turns[0], cut), previous, progress, root)
  const next: ChatMessage[] = [
    ...prefix,
    { role: 'user', content },
    ...fitToolOutputs(full.slice(cut))
  ]
  const removed = before - JSON.stringify(next).length
  // Do not invalidate a hot prefix just to save a small part of a recent large turn.
  return removed > (force ? 0 : Math.max(8000, active * 0.25))
    ? { messages: next, removed }
    : unchanged
}
