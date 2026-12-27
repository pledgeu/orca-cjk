import 'tsx/cjs'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { access, constants, readFile, mkdir, stat, lstat, realpath } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { basename, dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { buildReport, checkGrader, rescore, score } from './score.mjs'

const require = createRequire(import.meta.url)
const {
  createCollaboration,
  createJudgeRotation
} = require('../../src/main/runtime/harness/collaboration.ts')
const { planCollaboration } = require('../../src/main/runtime/harness/collaboration-plan.ts')
const { collectDrafts } = require('../../src/main/runtime/harness/collaboration-prompts.ts')
const { parseConfig } = require('../../src/main/ipc/orca-cjk/profile.ts')
const { validateConnection } = require('../../src/main/runtime/harness/gateway.ts')
const { priceCjkRun } = require('../../src/shared/orca-cjk-cost.ts')
const { validatePrices } = require('../../src/main/runtime/harness/budget/price-book.ts')
const {
  durableWriteTempPath,
  writeFileDurable
} = require('../../src/main/filesystem/durable-file-write.ts')

function readConnections(entries, { remote, keyEnv = [] }) {
  const allowed = new Set(keyEnv)
  return new Map(
    Object.entries(entries).map(([id, entry]) => {
      if (entry.apiKey !== undefined) {
        throw new Error('Use keyEnv and remove the API key from the configuration')
      }
      const host = new URL(entry.baseUrl).hostname
      const local = ['localhost', '127.0.0.1', '[::1]'].includes(host)
      if (!local && remote !== true) {
        throw new Error('External runs require --allow-remote')
      }
      if (
        entry.keyEnv !== undefined &&
        (!allowed.has(entry.keyEnv) || !/^[A-Za-z_]\w*$/.test(entry.keyEnv))
      ) {
        throw new Error(
          'Authorize each requested environment variable explicitly with --key-env NAME'
        )
      }
      const key = entry.keyEnv ? process.env[entry.keyEnv] : local ? 'local-evaluation' : undefined
      if (!key) {
        throw new Error('Missing key environment variable')
      }
      return [id, validateConnection({ baseUrl: entry.baseUrl, apiKey: key })]
    })
  )
}

function validateInput(items, configs, rotation) {
  if (!items.length || !configs.length) {
    throw new Error('Provide questions and configurations')
  }
  if (rotation !== undefined && typeof rotation !== 'boolean') {
    throw new Error('judgeRotation must be a boolean')
  }
  if (
    new Set(configs.map((c) => c.name)).size !== configs.length ||
    new Set(items.map((i) => i.id)).size !== items.length
  ) {
    throw new Error('IDs and configuration names must be unique')
  }
  for (const c of configs) {
    if (
      typeof c.name !== 'string' ||
      !c.name.trim() ||
      c.name.length > 100 ||
      /\p{Cc}/u.test(c.name)
    ) {
      throw new Error('Invalid configuration name')
    }
  }
  for (const item of items) {
    if (
      typeof item.id !== 'string' ||
      !item.id.trim() ||
      typeof item.prompt !== 'string' ||
      !item.prompt.trim() ||
      item.prompt.length > 64000 ||
      /\bsk-[\w-]{16,}/i.test(item.prompt)
    ) {
      throw new Error('Invalid question')
    }
    if (!['exact', 'numeric', 'manual', 'command'].includes(item.score)) {
      throw new Error('Unknown scoring method')
    }
    if (
      item.score === 'manual' &&
      (item.ratings !== undefined || configs.some((c) => c.config.saveBodies === false))
    ) {
      throw new Error(
        'Manual grading requires saved answers. Use --rescore and --ratings to grade them offline.'
      )
    }
    if (
      item.score === 'numeric' &&
      (!Number.isFinite(item.expected) ||
        !Number.isFinite(item.tolerance ?? 0) ||
        (item.tolerance ?? 0) < 0)
    ) {
      throw new Error('Invalid numeric reference')
    }
    if (item.score === 'exact' && !['string', 'number', 'boolean'].includes(typeof item.expected)) {
      throw new Error('Missing exact reference')
    }
  }
}

function receipt(run, prices) {
  const cost = priceCjkRun(run, prices)
  const sent = run.steps.filter((s) => s.sent && !s.reused)
  return {
    runId: run.id,
    calls: run.calls,
    elapsedMs: (run.finishedAt ?? Date.now()) - run.startedAt,
    status: run.status,
    tokens:
      sent.length && sent.every((s) => s.usage?.total != null)
        ? sent.reduce((n, s) => n + s.usage.total, 0)
        : null,
    cost: cost.costEstimate ?? null,
    currency: cost.currency,
    steps: sent.map((s) => ({
      stage: s.stage,
      host: s.host,
      keyId: s.keyId,
      requestId: s.requestId,
      billed: s.billed,
      model: s.model,
      returnedModel: s.returnedModel,
      status: s.status,
      usage: s.usage,
      errorCode: s.errorCode
    }))
  }
}

async function rotate(request, connections, source, prices) {
  const results = []
  const drafts = collectDrafts(source.steps.filter((s) => s.stage === 'draft'))
  for (const m of request.members) {
    if (!drafts.some((s) => s.memberId === m.id)) {
      continue
    }
    const editor = { ...request.editor, model: m.model, keyId: m.keyId }
    const run = await createJudgeRotation(
      randomUUID(),
      connections,
      { ...request, editor },
      () => {},
      source
    ).run()
    const matches = drafts.filter((s) => s.text === run.answer?.trim())
    results.push({
      judge: m.id,
      adopted: matches.length === 1 ? matches[0].memberId : null,
      ...receipt(run, prices)
    })
  }
  return results
}

export async function evaluate(items, settings, options = {}) {
  const configs = settings.configs.map(({ name, config }) => ({
    name,
    config: parseConfig(config)
  }))
  validateInput(items, configs, settings.judgeRotation)
  const connections = readConnections(settings.connections, options)
  const prices = validatePrices(settings.prices ?? [])
  if (items.some((item) => item.score === 'command')) {
    await checkGrader(options.grader)
  }
  for (const { config } of configs) {
    for (const { prompt } of items) {
      planCollaboration('preflight', connections, { ...config, prompt })
    }
  }
  const details = []
  for (const { name, config } of configs) {
    const rows = []
    details.push({ name, rows })
    const members = config.mode === 'single' ? config.members.slice(0, 1) : config.members
    const repeated = new Set(members.map((m) => m.model)).size < members.length
    for (const item of items) {
      const request = { ...config, prompt: item.prompt }
      const run = await createCollaboration(randomUUID(), connections, request, () => {}).run()
      const answer = item.score === 'manual' ? run.answer : undefined
      const row = {
        id: item.id,
        score: item.score,
        repeated,
        answer,
        ...receipt(run, prices),
        rotations: [],
        passed: false
      }
      rows.push(row)
      if (run.status !== 'completed') {
        continue
      }
      try {
        row.passed = await score(item, name, run.answer, options.grader)
      } catch (error) {
        if (item.score !== 'command') {
          throw error
        }
        row.passed = null
        row.scoreError = 'grader'
        return buildReport(items.length, details)
      }
      if (settings.judgeRotation && config.mode !== 'single') {
        row.rotations = await rotate(request, connections, run, prices)
      }
    }
  }
  return buildReport(items.length, details)
}

async function readLines(file) {
  return (await readFile(file, 'utf8'))
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line))
}

export async function reportPaths(inputs, out, directory = join(homedir(), '.orca-cjk', 'eval')) {
  const paths = {
    latest: join(directory, 'latest.json'),
    full: resolve(out ?? join(directory, `${Date.now()}-${randomUUID()}.json`))
  }
  const files = await Promise.all(inputs.map((file) => stat(file, { bigint: true })))
  const destinations = []
  for (const path of [paths.full, paths.latest]) {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    await access(dirname(path), constants.W_OK)
    const target = await lstat(path, { bigint: true }).catch((error) => {
      if (error.code !== 'ENOENT') {
        throw error
      }
    })
    if (target) {
      if (
        !target.isFile() ||
        files.some((file) => file.dev === target.dev && file.ino === target.ino)
      ) {
        throw new Error('Reports must be regular files distinct from all inputs')
      }
      files.push(target)
    }
    const real = join(await realpath(dirname(path)), basename(path))
    if (destinations.includes(real.toLowerCase())) {
      throw new Error('Choose a full report path other than latest.json')
    }
    destinations.push(real.toLowerCase())
  }
  return paths
}

async function main() {
  const { values } = parseArgs({
    options: {
      cases: { type: 'string' },
      configs: { type: 'string' },
      out: { type: 'string' },
      grader: { type: 'string' },
      'key-env': { type: 'string', multiple: true },
      'allow-remote': { type: 'boolean' },
      rescore: { type: 'string' },
      ratings: { type: 'string' }
    }
  })
  const offline = !!(values.rescore || values.ratings)
  if (
    offline &&
    (!values.rescore ||
      !values.ratings ||
      values.cases ||
      values.configs ||
      values.grader ||
      values['key-env'] ||
      values['allow-remote'])
  ) {
    throw new Error('Use --rescore report.json --ratings ratings.jsonl [--out graded.json]')
  }
  if (!offline && (!values.cases || !values.configs)) {
    throw new Error('Use --cases questions.jsonl --configs setup.json [--out report.json]')
  }
  const paths = await reportPaths(
    [values.cases, values.configs, values.grader, values.rescore, values.ratings].filter(Boolean),
    values.out
  )
  const report = offline
    ? rescore(JSON.parse(await readFile(values.rescore, 'utf8')), await readLines(values.ratings))
    : await evaluate(
        await readLines(values.cases),
        JSON.parse(await readFile(values.configs, 'utf8')),
        {
          grader: values.grader,
          remote: values['allow-remote'],
          keyEnv: values['key-env']
        }
      )
  const contents = JSON.stringify(report, null, 2)
  for (const path of [paths.full, paths.latest]) {
    await writeFileDurable(durableWriteTempPath(path), path, contents, 0o600)
    console.log('Saved', basename(path))
  }
  console.table(
    report.results.map(({ name, passRate, totals, p95Ms, costPerSuccess }) => ({
      name,
      passRate,
      baseCalls: totals.base.calls,
      rotationCalls: totals.rotations.calls,
      allCalls: totals.allIn.calls,
      allTokens: totals.allIn.tokens,
      allCost: totals.allIn.cost,
      currency: totals.allIn.currency,
      p95Ms,
      costPerSuccess
    }))
  )
  if (report.incomplete) {
    throw new Error('Grader error. Stopped and saved the partial report.')
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(
      error instanceof SyntaxError
        ? 'Invalid input JSON'
        : error.message.replace(/sk-[\w-]{8,}/g, '[redacted]')
    )
    process.exitCode = 1
  })
}
