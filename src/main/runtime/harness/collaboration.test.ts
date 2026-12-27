import { afterEach, expect, it } from 'vitest'
import type { CjkRequest } from '#shared/orca-cjk'
import { setMainHttpClient } from '../../network/http-client'
import { createCollaboration, createJudgeRotation } from './collaboration'
import { reviewAssignment } from './collaboration-prompts'
import { listModels, normalizeBaseUrl } from './gateway'
import { readChatResponse } from './gateway-response'
import { ToolStream } from './repository/stream'

const baseUrl = 'https://gateway.example.test/proxy'
const connections = new Map([
  ['default', { baseUrl, apiKey: 'primary-test-credential' }],
  ['second', { baseUrl, apiKey: 'secondary-test-credential' }]
])
const request: CjkRequest = {
  mode: 'heming',
  prompt: 'Check 20 + 22.',
  members: [
    { id: 'left', model: 'first', role: '', skillIds: ['add'] },
    { id: 'right', model: 'second', keyId: 'second', role: '', skillIds: ['verify'] }
  ],
  editor: { id: 'editor', model: 'judge', keyId: 'second', role: '', skillIds: [] },
  skills: [
    { id: 'add', name: 'Add', content: 'left-private-marker' },
    { id: 'verify', name: 'Verify', content: 'right-private-marker' }
  ],
  concurrency: 2,
  maxCalls: 5
}

function reply(content: string) {
  return Response.json({ choices: [{ message: { content } }] })
}

afterEach(() => setMainHttpClient(null))

it('keeps the key, Skill and blind review target bound to each member through finalization', async () => {
  setMainHttpClient({
    proxySession: () => null,
    async fetch(url, init) {
      init?.beforeSend?.()
      const body = JSON.parse(String(init?.body))
      const { model, messages } = body
      const [system, user] = messages
      const first = model === 'first'
      const expected = first ? 'Bearer primary-test-credential' : 'Bearer secondary-test-credential'
      if (
        url !== 'https://gateway.example.test/proxy/v1/chat/completions' ||
        'max_tokens' in body ||
        'max_completion_tokens' in body ||
        'max_output_tokens' in body ||
        new Headers(init?.headers).get('authorization') !== expected ||
        system.content.includes('left-private-marker') !== first ||
        system.content.includes('right-private-marker') !== (model === 'second') ||
        user.content.includes('private-marker') ||
        user.content.includes('署名') ||
        String(init?.body).includes('test-credential')
      ) {
        return new Response(null, { status: 403 })
      }
      if (user.content === request.prompt) {
        return reply(first ? '41\n署名：First' : '42\n署名：Second')
      }
      const { candidates } = JSON.parse(user.content)
      if (model === 'judge') {
        return reply(JSON.stringify(candidates))
      }
      return reply(
        `\x60\x60\x60json\n[{"id":"A1","review":"checked ${candidates[0].text}"}]\n\x60\x60\x60`
      )
    }
  })
  const run = await createCollaboration('ok', connections, request, () => {}).run()
  expect(run.status).toBe('completed')
  expect(run.steps.filter((step) => step.stage === 'review').map((step) => step.reviews)).toEqual([
    [{ memberId: 'right', text: 'checked 42' }],
    [{ memberId: 'left', text: 'checked 41' }]
  ])
  expect(JSON.parse(run.answer!)).toEqual(
    expect.arrayContaining([
      { text: '41', reviews: ['checked 41'] },
      { text: '42', reviews: ['checked 42'] }
    ])
  )
})

it('binds plain reviews with literal quotes only when the peer is unambiguous', () => {
  const [author, reviewer] = request.members
  const peers = [{ memberId: author.id, text: '41' }]
  const opinion = 'Recheck "41".\n20 + 22 = 42.'
  const single = reviewAssignment('', request.prompt, peers, reviewer)
  expect(single.parse('- A2: wrong peer')).toBeUndefined()
  expect(single.parse(opinion)).toEqual([{ memberId: 'left', text: opinion }])
  expect(single.parse('[{"id":"A2","review":"wrong target"}]')).toBeUndefined()
  const multiple = reviewAssignment(
    '',
    request.prompt,
    [...peers, { memberId: 'third', text: '42' }],
    reviewer
  )
  expect(multiple.parse(opinion)).toBeUndefined()
})

it('rejects an unbound editor before dispatch instead of billing the default key', () => {
  const editor = { ...request.editor, keyId: 'missing' }
  expect(() => createCollaboration('bad', connections, { ...request, editor }, () => {})).toThrow(
    /Key/
  )
})

it('discards a late response after cancellation and retains the other branch', async () => {
  const started = Promise.withResolvers<void>()
  const late = Promise.withResolvers<Response>()
  setMainHttpClient({
    proxySession: () => null,
    async fetch(_url, init) {
      init?.beforeSend?.()
      if (JSON.parse(String(init?.body)).model === 'first') {
        started.resolve()
        return late.promise
      }
      return reply('Retained')
    }
  })
  const job = createCollaboration('cancel', connections, request, () => {})
  const pending = job.run()
  await started.promise
  job.cancel('left')
  late.resolve(reply('Late result'))
  const run = await pending
  expect(run.status).toBe('cancelled')
  expect(run.steps).toMatchObject([
    { memberId: 'left', status: 'cancelled' },
    { memberId: 'right', status: 'completed', text: 'Retained' }
  ])
  expect(run.steps[0].text).toBeUndefined()
  expect(run.answer).toBeUndefined()
})

const three: CjkRequest = {
  ...request,
  members: [...request.members, { id: 'middle', model: 'third', role: '', skillIds: [] }],
  maxCalls: 7
}

function gateway(response: (model: string, content: string) => Response | Promise<Response>) {
  setMainHttpClient({
    proxySession: () => null,
    async fetch(_url, init) {
      init?.beforeSend?.()
      const { model, messages } = JSON.parse(String(init?.body))
      return response(model, messages[1].content)
    }
  })
}

it('blocks only the forbidden key and keeps unsent requests separate from unknown charges', async () => {
  const config: CjkRequest = { ...three, mode: 'team', concurrency: 1 }
  gateway((model, content) => {
    if (model === 'first') {
      return new Response('primary-test-credential', {
        status: 403,
        headers: { 'x-request-id': 'rejected' }
      })
    }
    return reply(model === 'judge' ? JSON.parse(content).missing.join(',') : '42')
  })
  const result = await createCollaboration('forbidden', connections, config, () => {}).run()
  expect(result).toMatchObject({
    status: 'completed',
    attempted: 3,
    calls: 3,
    planned: 4,
    steps: [
      {
        status: 'failed',
        errorCode: 'forbidden',
        requestId: 'rejected',
        sent: true,
        billed: 'unknown'
      },
      { status: 'completed', sent: true, billed: 'unknown' },
      { status: 'blocked', errorCode: 'forbidden', sent: false, billed: 'none' },
      { status: 'completed', sent: true }
    ]
  })
  expect(result.answer).not.toMatch(/middle|left|first|third/)
  expect(JSON.stringify(result)).not.toContain('primary-test-credential')
})

it('uses Retry-After only for later steps, never replaying the rejected step', async () => {
  let retryAfter = '0'
  gateway((model) =>
    model === 'first'
      ? new Response(null, { status: 429, headers: { 'retry-after': retryAfter } })
      : reply('42')
  )
  const config: CjkRequest = { ...three, mode: 'team', concurrency: 1, maxWaitMs: 100 }
  const ready = await createCollaboration('ready', connections, config, () => {}).run()
  expect(ready.steps[0]).toMatchObject({ status: 'failed', errorCode: 'rate_limit' })
  expect(ready.steps[2]).toMatchObject({ status: 'completed', sent: true })
  expect(ready.calls).toBe(4)
  retryAfter = '300'
  const blocked = await createCollaboration('paused', connections, config, () => {}).run()
  expect(blocked.steps[2]).toMatchObject({ status: 'blocked', sent: false, billed: 'none' })
  expect(blocked.calls).toBe(3)
})

it('cancels pending dispatch during ledger write and skips billing on a failed persistence barrier', async () => {
  const started = Promise.withResolvers<void>()
  const writing = Promise.withResolvers<void>()
  const config: CjkRequest = { ...request, mode: 'single' }
  gateway(() => reply('Must not arrive'))
  const job = createCollaboration('cancel-before', connections, config, async (run) => {
    if (run.steps[0].status === 'running' && run.steps[0].sent) {
      started.resolve()
      await writing.promise
    }
  })
  const result = job.run()
  await started.promise
  job.cancel()
  writing.resolve()
  expect(await result).toMatchObject({
    calls: 0,
    status: 'cancelled',
    steps: [{ status: 'cancelled', sent: false, billed: 'none' }]
  })
  const rejected = await createCollaboration('failed-write', connections, config, async (run) => {
    if (run.steps[0].status === 'running' && run.steps[0].sent) {
      throw new Error('Disk full')
    }
  }).run()
  expect(rejected).toMatchObject({
    calls: 0,
    status: 'failed',
    steps: [{ status: 'blocked', errorCode: 'ledger', sent: false, billed: 'none' }]
  })
  gateway(() => reply('Keep this answer'))
  const unsaved = await createCollaboration(
    'failed-final-write',
    connections,
    config,
    async (run) => {
      if (run.status === 'completed') {
        throw new Error('Disk full')
      }
    }
  ).run()
  expect(unsaved).toMatchObject({
    calls: 1,
    status: 'failed',
    errorCode: 'ledger',
    answer: 'Keep this answer'
  })
})

it('retains charge uncertainty and the header receipt across cancellation of an in-flight stream', async () => {
  const started = Promise.withResolvers<void>()
  gateway((model) => {
    if (model !== 'first') {
      return reply('Survivor')
    }
    return new Response(new ReadableStream<Uint8Array>(), {
      headers: { 'x-request-id': 'in-flight', 'content-type': 'text/event-stream' }
    })
  })
  const job = createCollaboration(
    'partial',
    connections,
    { ...request, mode: 'team', stream: true },
    (run) => {
      if (run.steps[0].requestId) {
        started.resolve()
      }
    }
  )
  const pending = job.run()
  await started.promise
  job.cancel('left')
  const result = await pending
  expect(result).toMatchObject({ status: 'completed', calls: 3, answer: 'Survivor' })
  expect(result.steps[0]).toMatchObject({
    status: 'cancelled',
    sent: true,
    billed: 'unknown',
    requestId: 'in-flight'
  })
})

it('retries only the failed step and refuses to replay a content-filtered completion', async () => {
  gateway((model) =>
    Response.json({
      choices: [
        {
          message: { content: 'Partial' },
          finish_reason: model === 'first' ? 'length' : 'content_filter'
        }
      ]
    })
  )
  const source = await createCollaboration('truncated', connections, request, () => {}).run()
  expect(source.steps.map((item) => item.errorCode)).toEqual(['length', 'content_filter'])
  const original = structuredClone(source)
  gateway(() => reply('Complete'))
  expect(() =>
    createCollaboration('no', connections, request, () => {}, {
      source,
      stepId: source.steps[1].id
    })
  ).toThrow(/重试/)
  const retried = await createCollaboration('retry', connections, request, () => {}, {
    source,
    stepId: source.steps[0].id
  }).run()
  expect(source).toEqual(original)
  expect(retried).toMatchObject({
    sourceId: 'truncated',
    status: 'completed',
    calls: 1,
    planned: 1,
    steps: [
      { status: 'completed', sent: true, text: 'Complete' },
      { reused: true, sent: false, billed: 'none' }
    ]
  })
})

it('keeps review-to-draft attribution across a repair and finalizes only after explicit repair', async () => {
  let malformed = true
  const values: Record<string, string> = { first: '41', second: '42', third: '43' }
  gateway((model, content) => {
    if (content === three.prompt) {
      return reply(values[model])
    }
    const { candidates } = JSON.parse(content)
    if (model === 'judge') {
      return reply(JSON.stringify(candidates))
    }
    if (model === 'first' && malformed) {
      return reply('Unbound review')
    }
    return reply(
      candidates
        .map((entry: { id: string; text: string }) => `- ${entry.id}: saw ${entry.text}`)
        .join('\n')
    )
  })
  const source = await createCollaboration('broken', connections, three, () => {}).run()
  expect(source).toMatchObject({ calls: 6, status: 'failed' })
  const step = source.steps[3]
  expect(step).toMatchObject({ status: 'needs_repair', text: 'Unbound review' })
  malformed = false
  const result = await createCollaboration('repair', connections, three, () => {}, {
    source,
    stepId: step.id,
    repair: true
  }).run()
  expect(result).toMatchObject({ calls: 2, status: 'completed', sourceId: 'broken' })
  expect(result.steps[3].targetIds).toEqual(step.targetIds)
  expect(JSON.parse(result.answer!)).toEqual(
    expect.arrayContaining([
      { text: '41', reviews: ['saw 41', 'saw 41'] },
      { text: '42', reviews: ['saw 42', 'saw 42'] },
      { text: '43', reviews: ['saw 43', 'saw 43'] }
    ])
  )
  expect(step.status).toBe('needs_repair')
})

it('assigns distinct blind peer reviews per draft and reuses them when rotating the judge', async () => {
  const config: CjkRequest = {
    ...three,
    reviewStyle: 'per-draft',
    reviewersPerDraft: 2,
    maxCalls: 10
  }
  gateway((model, content) => {
    if (content === config.prompt) {
      const value: Record<string, string> = { first: '41', second: '42', third: '43' }
      return reply(`${model}\n${value[model]}\n署名：${model}`)
    }
    const { candidates } = JSON.parse(content)
    if (/left|right|middle|first|second|third|署名/.test(content)) {
      return new Response(null, { status: 400 })
    }
    return reply(candidates.length === 1 ? `saw ${candidates[0].text}` : JSON.stringify(candidates))
  })
  expect(() =>
    createCollaboration('over', connections, { ...config, maxCalls: 9 }, () => {})
  ).toThrow(/10/)
  const original = await createCollaboration('reviews', connections, config, () => {}).run()
  expect(original).toMatchObject({ calls: 10, planned: 10, status: 'completed' })
  const reviews = original.steps.filter((step) => step.stage === 'review')
  for (const member of ['left', 'right', 'middle']) {
    const others = reviews.filter((item) => item.targetIds?.[0] === member)
    expect(new Set(others.map((item) => item.memberId))).toEqual(
      new Set(['left', 'right', 'middle'].filter((other) => member !== other))
    )
  }
  const rotated = await createJudgeRotation(
    'judge',
    connections,
    {
      ...config,
      editor: { ...request.editor, model: 'alternate' }
    },
    () => {},
    original
  ).run()
  expect(rotated).toMatchObject({ calls: 1, planned: 1, status: 'completed' })
  expect(JSON.parse(rotated.answer!)).toEqual(
    expect.arrayContaining([
      { text: '41', reviews: ['saw 41', 'saw 41'] },
      { text: '42', reviews: ['saw 42', 'saw 42'] },
      { text: '43', reviews: ['saw 43', 'saw 43'] }
    ])
  )
})

function events(content: string) {
  const bytes = new TextEncoder().encode(content)
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const byte of bytes) {
        controller.enqueue(Uint8Array.of(byte))
      }
      controller.close()
    }
  })
  return new Response(stream, { headers: { 'content-type': 'text/event-stream; charset=utf-8' } })
}

it('preserves split UTF-8, CRLF, final usage, and unknown billing in a single streamed request', async () => {
  gateway(() =>
    events(
      ': heartbeat\r\n\r\ndata: {"id":"a1","model":"resolved","choices":[{"delta":{"content":"核查"}}]}\r\n\r\n' +
        'data: {"choices":[{"delta":{"content":"完成"},"finish_reason":"stop"}]}\n\n' +
        'data: {"choices":[],\ndata: "usage":{"prompt_tokens":20,"completion_tokens":5,"prompt_tokens_details":{"cached_tokens":12}}}\n\n' +
        'data: [DONE]'
    )
  )
  const partial: string[] = []
  const result = await createCollaboration(
    'stream',
    connections,
    { ...request, mode: 'single', stream: true },
    (run) => {
      const step = run.steps[0]
      if (step.status === 'running' && step.text) {
        partial.push(step.text)
      }
    }
  ).run()
  expect(partial).toContain('核查')
  expect(result).toMatchObject({
    calls: 1,
    status: 'completed',
    answer: '核查完成',
    steps: [
      {
        requestId: 'a1',
        returnedModel: 'resolved',
        streamed: true,
        billed: 'unknown',
        finishReason: 'stop',
        usage: { input: 20, output: 5, total: 25, cached: 12 }
      }
    ]
  })
})

it('rejects the entire streamed tool batch when the second call has truncated JSON', async () => {
  const stream = new ToolStream()
  const calls = [
    { index: 0, id: 'write', function: { name: 'shell', arguments: '{"command":"touch file"}' } },
    { index: 1, id: 'test', function: { name: 'verify', arguments: '{"command":' } }
  ]
  const frame = { choices: [{ delta: { tool_calls: calls }, finish_reason: 'tool_calls' }] }
  const result = await readChatResponse(
    events(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]`),
    'test-credential',
    undefined,
    new AbortController().signal,
    undefined,
    undefined,
    stream
  )
  expect(result).toMatchObject({ finishReason: 'tool_calls', text: '' })
  expect(() => stream.assistant('')).toThrow(SyntaxError)
})

it('rejects credential echoes crossing stream frames before they reach progress or history', async () => {
  gateway(() =>
    events(
      'data: {"choices":[{"delta":{"content":"Reply primary-test-"}}]}\n\n' +
        'data: {"choices":[{"delta":{"content":"credential"}}]}\n\n' +
        'data: [DONE]\n\n'
    )
  )
  const observed: string[] = []
  const result = await createCollaboration(
    'echo',
    connections,
    { ...request, mode: 'single', stream: true },
    (run) => {
      observed.push(JSON.stringify(run))
    }
  ).run()
  expect(result.status).toBe('failed')
  expect(observed.join('')).not.toContain('primary-test-')
})

it('does not resend an interrupted stream or expose it as a complete answer', async () => {
  gateway(() => events('data: {"id":"partial","choices":[{"delta":{"content":"Not done"}}]}\n\n'))
  const result = await createCollaboration(
    'lost',
    connections,
    { ...request, mode: 'single', stream: true },
    () => {}
  ).run()
  expect(result).toMatchObject({
    calls: 1,
    status: 'failed',
    steps: [{ status: 'unknown', sent: true, billed: 'unknown', requestId: 'partial' }]
  })
  expect(result.answer).toBeUndefined()
})

it('requires HTTPS or canonical loopback and strips echoed credentials from discovery results', async () => {
  for (const invalid of [
    'http://0.0.0.0',
    'http://public.test',
    'http://127.1',
    'http://0x7f000001',
    'https://name:pass@host',
    'https://host/api?key=unsafe',
    'https://host/#key'
  ]) {
    expect(() => normalizeBaseUrl(invalid)).toThrow(/网关/)
  }
  expect(normalizeBaseUrl('http://[::1]:9988/proxy/')).toBe('http://[::1]:9988/proxy/v1')
  expect(normalizeBaseUrl('http://localhost:9999/openai/')).toBe('http://localhost:9999/openai')
  expect(normalizeBaseUrl('http://127.0.0.1/v1/')).toBe('http://127.0.0.1/v1')
  const connection = connections.get('default')!
  setMainHttpClient({
    proxySession: () => null,
    async fetch(_url, init) {
      if (init?.redirect !== 'manual' || init.credentials !== 'omit') {
        return new Response(null, { status: 400 })
      }
      return Response.json({ data: [{ id: 'model' }, { id: connection.apiKey }, { id: 'model' }] })
    }
  })
  expect(await listModels(connection)).toEqual(['model'])
})

it('blocks redirects, tool calls and malformed responses without leaking gateway secrets', async () => {
  const key = connections.get('default')!.apiKey
  const single: CjkRequest = { ...request, mode: 'single' }
  const scenarios: [Response, string][] = [
    [
      new Response(null, {
        status: 302,
        headers: { location: 'https://untrusted.test', 'x-request-id': key }
      }),
      'redirect'
    ],
    [new Response(key, { status: 401, headers: { 'x-request-id': key } }), 'invalid_key'],
    [Response.json({ error: { message: key } }, { status: 500 }), 'http'],
    [new Response(key), 'invalid_response'],
    [new Response('{}', { headers: { 'content-length': '5000000' } }), 'invalid_response'],
    [
      Response.json({
        model: key,
        id: key,
        choices: [{ message: { tool_calls: [{ id: key }], content: 'tool' } }]
      }),
      'tool_call'
    ]
  ]
  for (const [response, code] of scenarios) {
    gateway(() => response)
    const result = await createCollaboration(code, connections, single, () => {}).run()
    expect(result).toMatchObject({
      status: 'failed',
      calls: 1,
      steps: [{ errorCode: code, sent: true }]
    })
    expect(JSON.stringify(result)).not.toContain(key)
  }
})

it('withdraws an unsent dispatch when another job on its key is denied during persistence', async () => {
  const config: CjkRequest = {
    ...request,
    mode: 'team',
    members: request.members.map((member) => ({ ...member, keyId: 'default' }))
  }
  const awaitingIntent = Promise.withResolvers<void>()
  const permissionDenied = Promise.withResolvers<void>()
  gateway(async (model) => {
    if (model === 'first') {
      await awaitingIntent.promise
      return new Response(null, { status: 403 })
    }
    return reply('Should not be sent')
  })
  const result = await createCollaboration('denied', connections, config, async (run) => {
    const [first, second] = run.steps
    if (first.status === 'failed') {
      permissionDenied.resolve()
    } else if (second.sent) {
      awaitingIntent.resolve()
      await permissionDenied.promise
    }
  }).run()
  expect(result).toMatchObject({
    calls: 1,
    steps: [
      { status: 'failed', sent: true },
      { status: 'blocked', sent: false, billed: 'none', errorCode: 'forbidden' }
    ]
  })
})

it('stops every in-flight review of a cancelled optional member and keeps independent reviews', async () => {
  const config: CjkRequest = {
    ...three,
    requiredMembers: ['right', 'middle'],
    reviewStyle: 'per-draft',
    reviewersPerDraft: 2,
    maxCalls: 10
  }
  const pending = Promise.withResolvers<Response>()
  const ready = Promise.withResolvers<void>()
  const peerDrafts = new Set<string>()
  gateway((model, content) => {
    if (content === three.prompt) {
      return reply(model === 'first' ? '41' : model === 'second' ? '42' : '43')
    }
    if (model === 'first') {
      peerDrafts.add(JSON.parse(content).candidates[0].text)
      if (peerDrafts.has('42') && peerDrafts.has('43')) {
        ready.resolve()
      }
      return pending.promise
    }
    return reply('Retained')
  })
  const job = createCollaboration('many', connections, config, () => {})
  const running = job.run()
  await ready.promise
  job.cancel('left')
  pending.resolve(reply('Too late'))
  const result = await running
  expect(result.status).toBe('completed')
  expect(
    result.steps.filter((step) => step.stage === 'review' && step.memberId === 'left')
  ).toMatchObject([
    { status: 'cancelled', sent: true, billed: 'unknown' },
    { status: 'cancelled', sent: true, billed: 'unknown' }
  ])
  expect(JSON.stringify(result)).not.toContain('Too late')
  expect(result.answer).toBe('Retained')
})
