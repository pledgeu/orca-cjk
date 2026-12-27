import { spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'

function runGrader(grader, input) {
  return new Promise((done, reject) => {
    const path = resolve(grader)
    const child = spawn(process.execPath, input ? [path] : ['--check', path], {
      stdio: ['pipe', 'ignore', 'pipe'],
      windowsHide: true,
      timeout: 30_000,
      killSignal: 'SIGKILL',
      env: {
        ORCA_BACKGROUND_LAUNCH: '1',
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot
      }
    })
    let diagnostic = false
    child.stderr.on('data', () => {
      diagnostic = true
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) {
        done(true)
      } else if (input && code === 1 && !diagnostic) {
        done(false)
      } else {
        reject(new Error('Scoring command failed or timed out'))
      }
    })
    child.stdin.on('error', reject)
    child.stdin.end(input)
  })
}

export async function checkGrader(grader) {
  if (!grader || !(await stat(grader)).isFile()) {
    throw new Error('Pass a trusted Node scoring script via --grader')
  }
  await runGrader(grader)
}

export function score(item, _name, answer, grader) {
  if (item.score === 'manual') {
    return null
  }
  if (item.score === 'command') {
    return runGrader(
      grader,
      JSON.stringify({
        id: item.id,
        prompt: item.prompt,
        expected: item.expected,
        answer
      })
    )
  }
  if (item.score === 'numeric') {
    const n = Number(answer)
    return (
      !!answer.trim() &&
      Number.isFinite(n) &&
      Math.abs(n - Number(item.expected)) <= (item.tolerance ?? 0)
    )
  }
  return answer.trim() === String(item.expected).trim()
}

function percentile(values, p) {
  const sorted = values.slice().sort((a, b) => a - b)
  return sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)]
}

function sum(rows) {
  const currency = rows[0]?.currency
  const known = currency && rows.every((r) => Number.isFinite(r.cost) && r.currency === currency)
  return {
    calls: rows.reduce((total, row) => total + row.calls, 0),
    tokens: rows.every((r) => Number.isFinite(r.tokens))
      ? rows.reduce((total, row) => total + row.tokens, 0)
      : null,
    cost: !rows.length ? 0 : known ? rows.reduce((total, row) => total + row.cost, 0) : null,
    currency: known ? currency : undefined
  }
}

function totals(rows) {
  const rotations = rows.flatMap((row) => row.rotations ?? [])
  return { base: sum(rows), rotations: sum(rotations), allIn: sum([...rows, ...rotations]) }
}

export function summarize(name, rows) {
  const scored = rows.filter((r) => r.passed !== null)
  const passed = scored.filter((r) => r.passed).length
  const usage = totals(rows)
  const { cost } = usage.base
  return {
    name,
    scored: scored.length,
    passed,
    passRate: scored.length ? passed / scored.length : null,
    p95Ms: percentile(
      rows.map((r) => r.elapsedMs),
      0.95
    ),
    costPerSuccess: cost !== null && passed && scored.length === rows.length ? cost / passed : null,
    repeated: rows.some((r) => r.repeated),
    ...usage.base,
    totals: usage
  }
}

export function paired(rows, baseline) {
  const comparison = new Map(baseline.map((row) => [row.id, row.passed]))
  const diffs = rows.flatMap((row) => {
    const pairedScore = comparison.get(row.id)
    return row.passed == null || pairedScore == null
      ? []
      : [Number(row.passed) - Number(pairedScore)]
  })
  const n = diffs.length
  const delta = n ? diffs.reduce((s, d) => s + d, 0) / n : null
  if (n < 2) {
    return { n, delta, ci95: null }
  }
  let seed = 57
  const samples = Array.from({ length: 2000 }, () => {
    let sum = 0
    for (let i = 0; i < n; i++) {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
      sum += diffs[Math.floor((seed / 2 ** 32) * n)]
    }
    return sum / n
  })
  return { n, delta, ci95: [percentile(samples, 0.025), percentile(samples, 0.975)] }
}

export function judgeStats(rotations) {
  const ids = new Set(rotations.map((r) => r.judge))
  return [...ids].map((judge) => {
    const entries = rotations.filter((r) => r.judge === judge)
    const clear = entries.filter((r) => r.adopted !== null)
    return {
      judge,
      attempts: entries.length,
      identifiable: clear.length,
      insufficient: clear.length < 5,
      selfAdoption: clear.length
        ? clear.filter((r) => r.adopted === judge).length / clear.length
        : null
    }
  })
}

export function buildReport(questions, details) {
  const rows = details.flatMap((entry) => entry.rows)
  const results = details.map((entry) => ({
    ...summarize(entry.name, entry.rows),
    pairedToFirst: paired(entry.rows, details[0].rows)
  }))
  return {
    createdAt: Date.now(),
    questions,
    results,
    totals: totals(rows),
    incomplete: rows.some((row) => row.scoreError),
    details: details.map(({ name, rows: entries }) => ({
      name,
      rows: entries,
      judges: judgeStats(entries.flatMap((row) => row.rotations))
    }))
  }
}

export function rescore(report, ratings) {
  if (!ratings.length || !report.details?.length) {
    throw new Error('Provide a full evaluation report and at least one rating')
  }
  const details = structuredClone(report.details)
  const manual = new Map()
  for (const { rows } of details) {
    for (const row of rows) {
      if (row.score === 'manual' && row.status === 'completed' && typeof row.answer === 'string') {
        if (!row.runId || manual.has(row.runId)) {
          throw new Error('Missing or duplicate run ID')
        }
        manual.set(row.runId, row)
      }
    }
  }
  for (const { runId, passed } of ratings) {
    const row = manual.get(runId)
    if (!row || typeof passed !== 'boolean') {
      throw new Error('Each rating must reference one distinct completed manual run')
    }
    row.passed = passed
    manual.delete(runId)
  }
  return { ...buildReport(report.questions, details), rescoredFrom: report.createdAt }
}
