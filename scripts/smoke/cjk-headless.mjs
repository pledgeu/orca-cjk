import 'tsx/cjs'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { evaluate, reportPaths } from '../eval/run.mjs'
import { rescore } from '../eval/score.mjs'

const require = createRequire(import.meta.url)
const { createCollaboration } = require('../../src/main/runtime/harness/collaboration.ts')
const { priceCjkRun } = require('../../src/shared/orca-cjk-cost.ts')
const { parseConfig } = require('../../src/main/ipc/orca-cjk/profile.ts')

const author = (model) => ({ id: model, model, role: '', skillIds: [] })
const config = parseConfig({
  mode: 'heming',
  members: ['first', 'second', 'third'].map(author),
  editor: author('judge'),
  skills: [],
  concurrency: 2,
  maxCalls: 10
})
const prices = [...config.members, config.editor].map(({ model }) => ({
  model,
  keyId: 'default',
  inputPerMillion: 1,
  outputPerMillion: 2,
  currency: 'USD'
}))
const wire = []
const server = createServer(async (req, res) => {
  const chunks = []
  for await (const chunk of req) {
    chunks.push(chunk)
  }
  const message = JSON.parse(Buffer.concat(chunks).toString())
  wire.push(Object.keys(message).sort())
  let payload
  try {
    payload = JSON.parse(message.messages[1].content)
  } catch {
    payload = null
  }
  const review = payload?.candidates && !payload.candidates[0].reviews
  const content = review
    ? payload.candidates.length === 1
      ? 'checked'
      : JSON.stringify(payload.candidates.map((c) => ({ id: c.id, review: 'checked' })))
    : '42'
  res.setHeader('Content-Type', 'application/json')
  res.end(
    JSON.stringify({
      id: randomUUID(),
      model: message.model,
      choices: [{ message: { content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 8, completion_tokens: 2, total_tokens: 10 }
    })
  )
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
try {
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`
  const connections = new Map([['default', { baseUrl, apiKey: 'local-evaluation' }]])
  const events = []
  const request = { ...config, reviewStyle: 'per-draft', reviewersPerDraft: 2, prompt: '20+22?' }
  const run = await createCollaboration(randomUUID(), connections, request, (r) => {
    events.push(r.seq)
  }).run()
  assert.equal(run.status, 'completed')
  assert.equal(run.answer, '42')
  assert.equal(run.calls, 10)
  assert.equal(
    run.steps.reduce((sum, s) => sum + s.usage.total, 0),
    100
  )
  assert.ok(events.length >= run.calls * 2 && events.every((s, i) => i === 0 || s > events[i - 1]))
  assert.ok(Math.abs(priceCjkRun(run, prices).costEstimate - 0.00012) < 1e-12)
  for (const m of config.members) {
    const rr = run.steps.filter(
      (s) => s.stage === 'review' && s.reviews.some((r) => r.memberId === m.id)
    )
    assert.equal(new Set(rr.map((s) => s.memberId)).size, 2)
    assert.ok(rr.every((s) => s.memberId !== m.id))
  }
  const items = Array.from({ length: 10 }, (_, i) => ({
    id: `q${i}`,
    prompt: `20+22? #${i}`,
    score: 'numeric',
    expected: 42,
    tolerance: 0
  }))
  const configs = ['single', 'team', 'heming'].map((mode) => ({
    name: mode,
    config: { ...config, mode }
  }))
  const report = await evaluate(items, {
    configs,
    connections: { default: { baseUrl } },
    prices,
    judgeRotation: true
  })
  assert.equal(report.results.length, 3)
  for (const row of report.results) {
    assert.equal(row.scored, 10)
    assert.equal(row.passRate, 1)
    assert.deepEqual(row.pairedToFirst.ci95, [0, 0])
    assert.ok(row.costPerSuccess > 0)
  }
  assert.equal(report.details[2].judges.length, 3)
  assert.ok(report.details[2].judges.every((j) => j.insufficient && j.attempts === 10))
  assert.equal(wire.length, 190)
  assert.equal(report.totals.base.calls, 120)
  assert.equal(report.totals.rotations.calls, 60)
  assert.equal(report.totals.allIn.calls, 180)
  assert.equal(report.totals.allIn.tokens, 1800)
  assert.ok(Math.abs(report.totals.allIn.cost - 0.00216) < 1e-12)
  assert.equal(report.results[2].totals.allIn.calls, 100)
  const local = { configs: configs.slice(0, 1), connections: { default: { baseUrl } } }
  await assert.rejects(evaluate(items.slice(0, 1), { ...local, judgeRotation: 'false' }), /boolean/)
  await assert.rejects(
    evaluate(items.slice(0, 1), {
      ...local,
      configs: [
        ...local.configs,
        {
          name: 'unbound',
          config: { ...config, editor: { ...config.editor, keyId: 'unknown' } }
        }
      ]
    }),
    /Key/
  )
  await assert.rejects(
    evaluate(items.slice(0, 1), {
      ...local,
      connections: { default: { baseUrl, keyEnv: 'PATH' } }
    }),
    /key-env/
  )
  assert.equal(wire.length, 190)
  const manualCases = [{ ...items[0], score: 'manual' }]
  await assert.rejects(
    evaluate(manualCases, {
      ...local,
      configs: [{ name: 'private', config: { ...config, sensitivity: 'sensitive' } }]
    }),
    /saved answers/
  )
  const manual = await evaluate(manualCases, local)
  const response = manual.details[0].rows[0]
  assert.equal(response.answer, '42')
  assert.equal(response.passed, null)
  assert.equal(response.steps[0].host, new URL(baseUrl).host)
  assert.equal(response.steps[0].keyId, 'default')
  assert.ok(response.steps[0].requestId)
  const rating = { runId: response.runId, passed: true }
  const graded = rescore(manual, [rating])
  assert.equal(response.passed, null)
  assert.equal(graded.results[0].passRate, 1)
  assert.equal(graded.totals.allIn.cost, null)
  assert.throws(() => rescore(manual, [rating, rating]), /distinct/)
  assert.equal(wire.length, 191)
  const directory = await mkdtemp(join(tmpdir(), 'orca-cjk-smoke-'))
  try {
    const full = join(directory, 'full.json')
    const ratings = join(directory, 'ratings.jsonl')
    const output = join(directory, 'graded.json')
    await writeFile(full, JSON.stringify(manual))
    await writeFile(ratings, JSON.stringify(rating))
    await promisify(execFile)(
      process.execPath,
      [
        fileURLToPath(new URL('../eval/run.mjs', import.meta.url)),
        '--rescore',
        full,
        '--ratings',
        ratings,
        '--out',
        output
      ],
      {
        windowsHide: true,
        env: {
          ...process.env,
          HOME: directory,
          USERPROFILE: directory,
          ORCA_BACKGROUND_LAUNCH: '1'
        }
      }
    )
    const latest = await readFile(join(directory, '.orca-cjk', 'eval', 'latest.json'), 'utf8')
    assert.equal(latest, await readFile(output, 'utf8'))
    assert.equal(JSON.parse(latest).details[0].rows[0].passed, true)
    assert.equal(JSON.parse(await readFile(full, 'utf8')).details[0].rows[0].passed, null)
    const grader = join(directory, 'grader.mjs')
    const cases = items
      .slice(0, 2)
      .map((item, index) => ({ ...item, score: 'command', expected: index === 0 ? 42 : 43 }))
    await assert.rejects(evaluate(cases, local, { grader }), /ENOENT/)
    await writeFile(
      grader,
      `
      let text = ''
      for await (const chunk of process.stdin) text += chunk
      const { answer, expected } = JSON.parse(text)
      if (process.env.ORCA_BACKGROUND_LAUNCH !== '1') throw new Error('Unprotected launch')
      process.exitCode = Number(answer) === expected ? 0 : 1
    `,
      { mode: 0o600 }
    )
    await assert.rejects(reportPaths([grader], grader, directory), /distinct/)
    await assert.rejects(reportPaths([], join(directory, 'latest.json'), directory), /latest/)
    assert.equal(wire.length, 191)
    const scored = await evaluate(cases, local, { grader })
    assert.equal(scored.results[0].passRate, 0.5)
    await writeFile(grader, "throw new Error('broken scorer')")
    const partial = await evaluate(cases, local, { grader })
    assert.equal(partial.incomplete, true)
    assert.equal(partial.totals.allIn.calls, 1)
    assert.equal(partial.results[0].passRate, null)
    assert.equal(partial.details[0].rows[0].scoreError, 'grader')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
  assert.equal(wire.length, 194)
  assert.ok(wire.every((keys) => keys.join(',') === 'messages,model,stream'))
  console.log('CJK local smoke passed', {
    events: events.length,
    questions: items.length,
    configurations: configs.length,
    requests: wire.length
  })
} finally {
  server.close()
  server.closeAllConnections()
}
