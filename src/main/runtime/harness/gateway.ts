import type { ToolStream } from './repository/stream'
import { JsonTextStructureCapacityError } from '#shared/json-stream/json-text-structure-limit'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import {
  FetchResponseBodyTooLargeError,
  readFetchResponseJsonWithinLimit
} from '#shared/network/fetch-response-body'
import { isCanonicalIpv4Loopback } from '#shared/network/loopback-address'
import { parseRetryAfterHeaderMs } from '#shared/network/retry-after-header'
import type { CjkConfig, CjkConnection } from '#shared/orca-cjk'
import { isPlainRecord } from '#shared/validation/plain-record'
import { cancelUnreadResponseBody } from '../../lib/unread-response-body'
import { getMainHttpClient } from '../../network/http-client'
import { echoesCredential, readChatResponse, RESPONSE_BYTES, safeId } from './gateway-response'

export class GatewayError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly requestId?: string,
    readonly code = 'invalid_response',
    readonly retryAfterMs?: number
  ) {
    super(message)
  }
}

export function normalizeBaseUrl(value: string): string {
  const input = value.trim()
  const url = URL.parse(input)
  const authority = /^https?:\/\/([^/]+)/i.exec(input)?.[1]
  if (
    !url ||
    !authority ||
    authority.includes('@') ||
    /[?#\\\s]/.test(input) ||
    url.username ||
    url.password
  ) {
    throw new GatewayError('请填写完整的网关地址，移除用户名、密码、查询参数和片段。')
  }
  // URL.parse also accepts shortened, hex and octal IPv4 addresses.
  const host = authority.replace(/:\d+$/, '').toLowerCase()
  const local = host === 'localhost' || host === '[::1]' || isCanonicalIpv4Loopback(host)
  if (url.protocol !== 'https:' && !local) {
    throw new GatewayError('网关需要 HTTPS。本机调试可以使用 localhost 或回环 IP。')
  }
  const path = url.pathname.replace(/\/+$/, '')
  const suffix = /\/(v1|openai)$/.test(path) ? '' : '/v1'
  return `${url.origin}${path}${suffix}`
}

export function validateConnection(connection: CjkConnection): CjkConnection {
  const baseUrl = normalizeBaseUrl(connection.baseUrl)
  const apiKey = connection.apiKey.trim()
  if (!/^[!-~]+$/.test(apiKey) || echoesCredential(baseUrl, apiKey)) {
    throw new GatewayError('请填写有效的 API Key。')
  }
  return { baseUrl, apiKey }
}

function statusError(response: Response, key: string, requestId?: string): GatewayError {
  const { status } = response
  if (status >= 300 && status < 400) {
    return new GatewayError(
      '网关返回重定向，已拦截。请填写最终服务地址。',
      status,
      requestId,
      'redirect'
    )
  }
  if (status === 401) {
    return new GatewayError('HTTP 401，Key 无效或已失效。', status, requestId, 'invalid_key')
  }
  if (status === 403) {
    return new GatewayError('HTTP 403，此 Key 无权访问该模型。', status, requestId, 'forbidden')
  }
  if (status === 429) {
    const header = safeId(response.headers.get('retry-after'), key)
    const delay =
      header === '0' ? 0 : (parseRetryAfterHeaderMs(header, Number.MAX_SAFE_INTEGER) ?? undefined)
    const wait = delay ? `，请等待 ${Math.ceil(delay / 1000)} 秒` : ''
    return new GatewayError(`HTTP 429，网关限流${wait}。`, status, requestId, 'rate_limit', delay)
  }
  return new GatewayError(
    `网关请求失败（HTTP ${status}），请检查地址、模型和服务状态。`,
    status,
    requestId,
    'http'
  )
}

export type NativeTools = { definitions: readonly object[]; response: ToolStream }
type Callbacks = {
  native?: NativeTools
  onDispatch?: () => void
  onRequestId?: (id: string) => void
  onText?: (text: string) => void
}

async function gatewayRequest<T>(
  { baseUrl, apiKey }: CjkConnection,
  signal: AbortSignal,
  read: (response: Response, requestId?: string) => Promise<T>,
  body?: string,
  callbacks: Callbacks = {}
): Promise<T> {
  const headers = new Headers({ Authorization: `Bearer ${apiKey}` })
  if (body) {
    headers.set('Content-Type', 'application/json')
  }
  let requestId: string | undefined
  let dispatched = false
  const dispatch = () => {
    signal.throwIfAborted()
    if (!dispatched) {
      dispatched = true
      callbacks.onDispatch?.()
    }
  }
  const path = body ? '/chat/completions' : '/models'
  async function send() {
    signal.throwIfAborted()
    const response = await getMainHttpClient().fetch(`${baseUrl}${path}`, {
      method: body ? 'POST' : 'GET',
      headers,
      body,
      cache: 'no-store',
      redirect: 'manual',
      credentials: 'omit',
      signal,
      beforeSend: dispatch
    })
    if (signal.aborted) {
      await cancelUnreadResponseBody(response)
      signal.throwIfAborted()
    }
    // A response also proves dispatch for injected clients without beforeSend.
    dispatch()
    requestId = safeId(response.headers.get('x-request-id'), apiKey)
    if (requestId) {
      callbacks.onRequestId?.(requestId)
    }
    if (!response.ok) {
      void cancelUnreadResponseBody(response)
      throw statusError(response, apiKey, requestId)
    }
    return read(response, requestId)
  }
  try {
    return await waitForPromiseWithSignal(send(), signal)
  } catch (error) {
    if (error instanceof GatewayError) {
      throw error
    }
    if (signal.aborted) {
      throw new GatewayError('网关请求已中止或超时。', undefined, requestId, 'timeout')
    }
    if (
      error instanceof SyntaxError ||
      error instanceof FetchResponseBodyTooLargeError ||
      error instanceof JsonTextStructureCapacityError
    ) {
      throw new GatewayError('网关响应格式不正确或响应体过大。', undefined, requestId)
    }
    throw new GatewayError('网关连接中断，未能确认请求结果。', undefined, requestId, 'network')
  }
}

export async function listModels(connection: CjkConnection, timeoutMs = 30_000): Promise<string[]> {
  const gateway = validateConnection(connection)
  const payload = await gatewayRequest(gateway, AbortSignal.timeout(timeoutMs), (response) =>
    readFetchResponseJsonWithinLimit<unknown>(response, RESPONSE_BYTES)
  )
  if (!isPlainRecord(payload) || !Array.isArray(payload.data)) {
    throw new GatewayError('网关未返回有效的模型列表。请检查 Base URL。')
  }
  const models = new Set<string>()
  for (const item of payload.data) {
    const id = isPlainRecord(item) && safeId(item.id, gateway.apiKey)
    if (id) {
      models.add(id)
    }
  }
  return [...models]
}

export type ChatMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  tool_call_id?: string
}

export async function completeChat(
  gateway: CjkConnection,
  model: string,
  messages: ChatMessage[],
  signal: AbortSignal,
  options: Callbacks & Pick<CjkConfig, 'stream' | 'seed' | 'temperature' | 'timeoutMs'> = {}
) {
  const { stream = false, temperature, seed, timeoutMs = 180_000 } = options
  const body = JSON.stringify({
    model,
    messages,
    stream,
    temperature,
    seed,
    tools: options.native?.definitions,
    stream_options: stream && options.native ? { include_usage: true } : undefined
  })
  if (
    (options.native && echoesCredential(body, gateway.apiKey)) ||
    echoesCredential(model, gateway.apiKey) ||
    messages.some(({ content }) => echoesCredential(content, gateway.apiKey))
  ) {
    throw new GatewayError('检测到凭据，不发送此请求。')
  }
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
  return gatewayRequest(
    gateway,
    deadline,
    (response, id) =>
      readChatResponse(
        response,
        gateway.apiKey,
        id,
        deadline,
        options.onText,
        options.onRequestId,
        options.native?.response
      ),
    body,
    options
  )
}
