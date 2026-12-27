import type { CjkRun, CjkStep } from '#shared/orca-cjk'

function redact(value: string) {
  return value
    .replace(/\b(?:sk-[\w-]{12,}|bearer\s+[\w.+/=-]+)/gi, '[credential]')
    .replace(
      /\b(?:api[_-]?key|authorization|access_token)["']?\s*[:=]\s*["']?[^\s"',;]+/gi,
      '[credential]'
    )
    .replace(/(?:file:\/\/\/|\b[a-z]:[\\/]|\\\\)[^\r\n"'<>]*/gi, '[path]')
    .replace(/(?<![\w:/.])\/(?!\/)(?:[^\s/]+\/[^\r\n"'<>]*|[^\s/]+)/g, '[path]')
}

function cell(value: unknown): string {
  const s = String(value ?? '')
  const prefix = typeof value === 'string' && /^\s*[=+@-]/.test(s) ? "'" : ''
  return `"${prefix}${s.replaceAll('"', '""')}"`
}

function row(s: CjkStep) {
  return {
    seq: s.seq,
    stage: s.stage,
    memberId: s.memberId,
    keyId: s.keyId,
    host: s.host,
    model: s.model,
    returnedModel: s.returnedModel,
    status: s.status,
    sent: s.sent,
    billed: s.billed,
    reused: !!s.reused,
    requestId: s.requestId,
    finishReason: s.finishReason,
    input: s.usage?.input,
    output: s.usage?.output,
    cached: s.usage?.cached,
    total: s.usage?.total,
    currency: s.price?.currency,
    inputPerMillion: s.price?.inputPerMillion,
    outputPerMillion: s.price?.outputPerMillion,
    cachedInputPerMillion: s.price?.cachedInputPerMillion,
    priceVersion: s.price?.updatedAt,
    costEstimate: s.costEstimate,
    startedAt: s.startedAt,
    finishedAt: s.finishedAt,
    errorCode: s.errorCode
  }
}

function indent(text: string) {
  return text
    .split(/\r?\n/)
    .map((line) => `    ${line}`)
    .join('\n')
}

export function exportCjkRun(source: CjkRun, format: 'markdown' | 'csv' | 'json'): string {
  const data = JSON.stringify(
    source,
    (key, value: unknown) => {
      if (
        [
          'connectionDigest',
          'apiKey',
          'content',
          'sealed',
          'baseUrl',
          'workspaceId',
          'outputDirectory'
        ].includes(key)
      ) {
        return undefined
      }
      return typeof value === 'string' ? redact(value) : value
    },
    2
  )
  if (format === 'json') {
    return data
  }
  const run: CjkRun = JSON.parse(data)
  if (format === 'csv') {
    const rows = run.steps.map(row)
    return `${[
      Object.keys(rows[0] ?? {}).join(','),
      ...rows.map((r) => Object.values(r).map(cell).join(','))
    ].join('\r\n')}\r\n`
  }
  if (format !== 'markdown') {
    throw new Error('未知导出格式。')
  }
  const { steps, prompt, answer, snapshot, ...summary } = run
  const sections = ['# cjk', indent(JSON.stringify(summary, null, 2))]
  if (prompt) {
    sections.push('## 任务', indent(prompt))
  }
  if (answer) {
    sections.push('## 定稿', indent(answer))
  }
  for (const step of steps) {
    const { text, reviews, ...info } = step
    sections.push(`## ${step.seq} · ${step.stage}`, indent(JSON.stringify(info, null, 2)))
    if (text) {
      sections.push(indent(text))
    }
    if (reviews) {
      sections.push(indent(JSON.stringify(reviews, null, 2)))
    }
  }
  if (snapshot) {
    sections.push('## 配置', indent(JSON.stringify(snapshot, null, 2)))
  }
  return `${sections.join('\n\n')}\n`
}
