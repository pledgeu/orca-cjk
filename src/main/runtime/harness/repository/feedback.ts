import type { ChatMessage } from '../gateway'
import type { readReceipt } from './verification'

type Receipt = ReturnType<typeof readReceipt>

function diff(before: string, after: string, previous: number) {
  const a = before.split('\n')
  const b = after.split('\n')
  let head = 0
  let tail = 0
  const size = Math.min(a.length, b.length)
  while (head < size && a[head] === b[head]) {
    head++
  }
  while (tail < size - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) {
    tail++
  }
  if (head + tail < 4) {
    return
  }
  const from = Math.max(0, head - 2)
  const end = Math.min(b.length, b.length - tail + 2)
  const stdout = b.slice(from, end).join('\n')
  if (stdout.length + 240 >= after.length * 0.6) {
    return
  }
  return {
    exitCode: 0,
    note: `对比操作 ${previous}，开头 ${head} 行、结尾 ${tail} 行不变。原共 ${a.length} 行，现共 ${b.length} 行。下列为新结果第 ${from + 1} 至 ${end} 行。需要完整内容请分段读。`,
    stdout
  }
}

export function createFeedback() {
  const original = new Map<string, string>()
  function materialize(content: string) {
    const [key] = content.split('\n', 1)
    const full = original.get(key)
    return full ? full + content.slice(key.length) : content
  }
  function retain(view: string, full: string) {
    original.set(view, full)
    return view
  }
  const sources = new Map<string, { stdout: string; operation: number }>()
  function project(key: string, data: Receipt, operation: number) {
    if (
      typeof data.stdout !== 'string' ||
      data.stdout.length < 1000 ||
      data.stderr ||
      data.truncated
    ) {
      return
    }
    const source = sources.get(key)
    if (source && data.stdout === source.stdout) {
      return retain(
        JSON.stringify({
          exitCode: 0,
          repeated: true,
          note: `已重新执行，完整输出同操作 ${source.operation}。`
        }),
        JSON.stringify(data)
      )
    }
    if (source) {
      const delta = diff(source.stdout, data.stdout, source.operation)
      if (delta) {
        return retain(JSON.stringify({ operation, ...delta }), JSON.stringify(data))
      }
    }
    // Delta references must always point to an actual full output in this context.
    if (sources.size >= 16) {
      sources.delete(sources.keys().next().value ?? '')
    }
    sources.set(key, { stdout: data.stdout, operation })
    return JSON.stringify({ exitCode: 0, operation, stdout: data.stdout })
  }
  return {
    project,
    retain,
    materialize,
    forgetSources: () => sources.clear(),
    reset() {
      sources.clear()
      original.clear()
    }
  }
}

// Large batches must fit even before the first history checkpoint.
export function fitToolOutputs(messages: ChatMessage[], restore?: (text: string) => string) {
  const replies = messages.filter((m) => m.role === 'tool')
  const target = 64_000
  if (JSON.stringify(replies).length <= target) {
    return messages
  }
  const quota = Math.max(1600, Math.floor(target / replies.length))
  return messages.map((m): ChatMessage => {
    if (m.role !== 'tool') {
      return m
    }
    const text = restore ? restore(m.content) : m.content
    const [key] = text.split('\n', 1)
    if (JSON.stringify(key).length <= quota) {
      return { ...m, content: text }
    }
    // Tool receipts are generated locally as a JSON object plus optional guidance.
    const data: Receipt = JSON.parse(key)
    const fields = ['stdout', 'stderr'].filter((k) => typeof data[k] === 'string' && data[k])
    const limit = Math.floor((quota - 300) / Math.max(1, fields.length))
    for (const field of fields) {
      const value = data[field]
      if (typeof value !== 'string') {
        continue
      }
      const size = JSON.stringify(JSON.stringify(value)).length
      if (size > limit) {
        let width = Math.floor((value.length * limit) / size / 2)
        while (
          width > 1 &&
          JSON.stringify(JSON.stringify(value.slice(0, width) + value.slice(-width))).length > limit
        ) {
          width = Math.floor(width * 0.8)
        }
        data[field] =
          `${value.slice(0, width)}\n[… 批量摘录省略 ${value.length - width * 2} 字符，请用 sed 按范围读取 …]\n${value.slice(-width)}`.toWellFormed()
        data.truncated = true
      }
    }
    return { ...m, content: JSON.stringify(data) + text.slice(key.length) }
  })
}
