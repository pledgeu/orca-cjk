import { afterEach, expect, it } from 'vitest'
import type { CjkRequest } from '#shared/orca-cjk'
import { setMainHttpClient } from '../../network/http-client'
import { createCollaboration } from './collaboration'
import { reviewAssignment } from './collaboration-prompts'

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
