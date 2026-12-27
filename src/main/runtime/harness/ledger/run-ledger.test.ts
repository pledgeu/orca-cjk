import { appendFile, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CjkRun, CjkStep } from '#shared/orca-cjk'
import { exportCjkRun } from './export'
import { RunLedger } from './run-ledger'

const now = Date.UTC(2026, 0, 15)
const first = '11111111-1111-4111-8111-111111111111'
const second = '22222222-2222-4222-8222-222222222222'
const third = '33333333-3333-4333-8333-333333333333'
let directory: string
let runs: string

beforeEach(async () => {
  vi.useFakeTimers({ now, toFake: ['Date'] })
  directory = await mkdtemp(join(tmpdir(), 'orca-cjk-ledger-'))
  runs = join(directory, 'orca-cjk', 'runs')
})

afterEach(async () => {
  vi.useRealTimers()
  await rm(directory, { recursive: true, force: true })
})

async function openLedger(): Promise<RunLedger> {
  const ledger = new RunLedger(directory)
  await ledger.load()
  return ledger
}

function completed(id: string, ageDays = 0, saveBodies = true): CjkRun {
  const startedAt = now - ageDays * 86_400_000
  return {
    id,
    seq: 3,
    mode: 'single',
    startedAt,
    finishedAt: startedAt + 10,
    status: 'completed',
    attempted: 1,
    calls: 1,
    planned: 1,
    prompt: 'private-prompt',
    answer: 'private-answer',
    snapshot: {
      mode: 'single',
      saveBodies,
      concurrency: 1,
      maxCalls: 1,
      members: [{ id: 'author', role: 'private-role', model: 'm', skillIds: [] }],
      editor: { id: 'editor', role: 'private-final-role', model: 'm', skillIds: [] },
      skills: []
    },
    steps: [
      {
        stage: 'draft',
        id: `${id}:1`,
        seq: 1,
        memberId: 'author',
        keyId: 'account',
        model: 'm',
        host: 'gateway.example.test',
        sent: true,
        billed: 'known',
        requestId: 'receipt-42',
        status: 'completed',
        usage: { input: 18, output: 24, total: 42 },
        text: 'private-step',
        reviews: [{ memberId: 'other', text: 'private-review' }]
      }
    ]
  }
}

it('recovers a torn log once, preserving the last receipt without dispatching or billing unsent steps', async () => {
  const ledger = await openLedger()
  const sent: CjkStep = {
    id: 'draft-1',
    seq: 1,
    stage: 'draft',
    memberId: 'a',
    keyId: 'account',
    host: 'gateway.example.test',
    model: 'm',
    status: 'running',
    billed: 'unknown',
    sent: true
  }
  const reserved: CjkStep = {
    ...sent,
    id: 'draft-2',
    seq: 2,
    memberId: 'b',
    sent: false,
    billed: 'none'
  }
  const queued: CjkStep = {
    ...reserved,
    id: 'final',
    seq: 3,
    stage: 'final',
    status: 'queued',
    memberId: 'editor'
  }
  const running: CjkRun = {
    id: first,
    seq: 1,
    mode: 'team',
    status: 'running',
    startedAt: now,
    attempted: 2,
    calls: 1,
    planned: 3,
    steps: [sent, reserved, queued]
  }
  await ledger.record({ ...running, costEstimate: 0.1, currency: 'CNY' })
  await ledger.record({
    ...running,
    seq: 2,
    steps: [{ ...sent, requestId: 'receipt-42' }, reserved, queued]
  })
  const log = join(runs, `${first}.jsonl`)
  await appendFile(log, '{"state":{"status":"completed","answer":"uncommitted')
  const recovered = await openLedger()
  expect(await recovered.getRun(first)).toMatchObject({
    status: 'interrupted',
    calls: 1,
    attempted: 2,
    steps: [
      { status: 'unknown', sent: true, requestId: 'receipt-42', billed: 'unknown' },
      { status: 'blocked', sent: false, billed: 'none' },
      { status: 'blocked', sent: false, billed: 'none' }
    ]
  })
  expect(await recovered.history()).toMatchObject([
    { id: first, status: 'interrupted', unknownCharges: 1 }
  ])
  expect((await recovered.getRun(first))?.costEstimate).toBeUndefined()
  const committed = await readFile(log, 'utf8')
  expect(committed).not.toContain('uncommitted')
  expect(committed.match(/"step\.dispatched"/g)).toEqual(['"step.dispatched"'])
  const restarted = await openLedger()
  expect(await restarted.getRun(first)).toEqual(await recovered.getRun(first))
  expect(await readFile(log, 'utf8')).toBe(committed)
})

it('keeps opted-out text out of both the event log and the history index', async () => {
  const ledger = await openLedger()
  await ledger.record(completed(first, 0, false))
  for (const file of await readdir(runs)) {
    expect(await readFile(join(runs, file), 'utf8')).not.toContain('private-')
  }
  const reopened = await openLedger()
  expect(await reopened.history()).toMatchObject([{ id: first, preview: '', usage: { total: 42 } }])
  expect(await reopened.getRun(first)).toMatchObject({
    retryable: false,
    steps: [{ requestId: 'receipt-42', usage: { input: 18, output: 24 } }]
  })
})

it('expires old bodies even on pinned runs, keeps pinned metadata and deletes just the selected run', async () => {
  const ledger = await openLedger()
  await ledger.record(completed(first, 91))
  await ledger.pin(first, true)
  await ledger.record(completed(second, 91))
  await ledger.record(completed(third, 31))
  const reopened = await openLedger()
  expect(await reopened.history()).toMatchObject([
    { id: first, pinned: true, preview: '' },
    { id: third, pinned: false, preview: '' }
  ])
  expect(await reopened.getRun(second)).toBeNull()
  for (const file of await readdir(runs)) {
    expect(file).not.toContain(second)
    expect(await readFile(join(runs, file), 'utf8')).not.toContain('private-')
  }
  await reopened.deleteRun(third)
  const remaining = await openLedger()
  expect(await remaining.history()).toMatchObject([
    { id: first, pinned: true, usage: { total: 42 } }
  ])
  expect(await remaining.getRun(first)).toMatchObject({ steps: [{ requestId: 'receipt-42' }] })
  expect((await readdir(runs)).some((file) => file.includes(third))).toBe(false)
})

it('escapes spreadsheet formulas and excludes credentials and absolute paths from every export', () => {
  const run = {
    ...completed(first),
    apiKey: 'export-secret-key',
    sealed: 'export-secret-cipher',
    prompt: 'authorization: Bearer export-secret-bearer\n/Users/export-secret-path/doc.txt',
    answer: 'file:///Users/export-secret-uri/file.txt\n{"api_key":"export-secret-json"}'
  }
  run.steps[0] = {
    ...run.steps[0],
    model: '\t=SUM(1,2)',
    memberId: '@cmd("example")',
    keyId: 'sk-export-secret-in-label',
    returnedModel: 'C:\\Users\\export-secret-windows\\private.txt'
  }
  const csv = exportCjkRun(run, 'csv')
  expect(csv).toContain(`"'\t=SUM(1,2)"`)
  expect(csv).toContain(`"'@cmd(""example"")"`)
  const json = exportCjkRun(run, 'json')
  expect(JSON.parse(json)).toMatchObject({
    steps: [{ requestId: 'receipt-42', usage: { total: 42 } }]
  })
  for (const text of [csv, json, exportCjkRun(run, 'markdown')]) {
    expect(text).toContain('receipt-42')
    expect(text).not.toContain('export-secret')
  }
})
