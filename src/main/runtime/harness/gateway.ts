import type { CjkConnection, CjkStep } from '#shared/orca-cjk'
import { readFetchResponseJsonWithinLimit } from '#shared/network/fetch-response-body'
import { isCanonicalIpv4Loopback } from '#shared/network/loopback-address'
import { isPlainRecord } from '#shared/validation/plain-record'
import { cancelUnreadResponseBody } from '../../lib/unread-response-body'
import { getMainHttpClient } from '../../network/http-client'

export class GatewayError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly requestId?: string
  ) {
    super(message)
  }
}

export function normalizeBaseUrl(value: string): string {
  const input = value.trim()
  const url = URL.parse(input)
  if (
    !url ||
    !/^https?:\/\//i.test(input) ||
    /[?#\\\s]/.test(input) ||
    url.username ||
    url.password
  ) {
    throw new GatewayError('请填写完整的网关地址，移除用户名、密码、查询参数和片段。')
  }
  const local =
    url.hostname === 'localhost' ||
    url.hostname === '[::1]' ||
    isCanonicalIpv4Loopback(url.hostname)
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
  if (!/^[!-~]+$/.test(apiKey)) {
    throw new GatewayError('请填写有效的 API Key。')
  }
  return { baseUrl, apiKey }
}

function echoesCredential(value: string, key: string): boolean {
  return key.length >= 8
    ? value.includes(key)
    : value.trim() === key || value.includes(`Bearer ${key}`)
}

function safeId(value: unknown, key: string): string | undefined {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > 256 ||
    echoesCredential(value, key)
  ) {
    return undefined
  }
  return value.trim()
}

function statusMessage(response: Response): string {
  const { status } = response
  if (status >= 300 && status < 400) {
    return '网关返回重定向，已拦截。请填写最终服务地址。'
  }
  if (status === 401 || status === 403) {
    return `HTTP ${status}，请检查 Key 和模型访问权限。`
  }
  if (status === 429) {
    const seconds = response.headers.get('retry-after')
    const wait = seconds && /^\d{1,6}$/.test(seconds) ? `，请等待 ${seconds} 秒` : ''
    return `HTTP 429，网关限流${wait}。`
  }
  return `网关请求失败（HTTP ${status}），请检查地址、模型和服务状态。`
}

async function gatewayJson(
  { baseUrl, apiKey }: CjkConnection,
  path: '/models' | '/chat/completions',
  signal: AbortSignal,
  body?: string
) {
  const headers = new Headers({ Authorization: `Bearer ${apiKey}` })
  if (body) {
    headers.set('Content-Type', 'application/json')
  }
  let requestId: string | undefined
  try {
    const response = await getMainHttpClient().fetch(`${baseUrl}${path}`, {
      method: body ? 'POST' : 'GET',
      headers,
      body,
      cache: 'no-store',
      redirect: 'manual',
      credentials: 'omit',
      signal
    })
    requestId = safeId(response.headers.get('x-request-id'), apiKey)
    if (!response.ok) {
      await cancelUnreadResponseBody(response)
      throw new GatewayError(statusMessage(response), response.status, requestId)
    }
    const payload = await readFetchResponseJsonWithinLimit<unknown>(response, 4 * 1024 * 1024)
    if (!isPlainRecord(payload)) {
      throw new GatewayError('网关响应格式不正确。', undefined, requestId)
    }
    return { payload, requestId }
  } catch (error) {
    if (error instanceof GatewayError) {
      throw error
    }
    const message = signal.aborted ? '网关请求已中止或超时。' : '网关连接中断或响应无效。'
    throw new GatewayError(message, undefined, requestId)
  }
}

export async function listModels(connection: CjkConnection): Promise<string[]> {
  const gateway = validateConnection(connection)
  const { payload } = await gatewayJson(gateway, '/models', AbortSignal.timeout(30_000))
  if (!Array.isArray(payload.data)) {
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

function tokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function readUsage(value: unknown): CjkStep['usage'] {
  if (!isPlainRecord(value)) {
    return undefined
  }
  const input = tokenCount(value.prompt_tokens)
  const output = tokenCount(value.completion_tokens)
  const total =
    tokenCount(value.total_tokens) ?? (input != null && output != null ? input + output : undefined)
  return input == null && output == null && total == null ? undefined : { input, output, total }
}

export type ChatMessage = { role: 'system' | 'user'; content: string }

export async function completeChat(
  gateway: CjkConnection,
  model: string,
  messages: ChatMessage[],
  signal: AbortSignal
) {
  const { payload, requestId } = await gatewayJson(
    gateway,
    '/chat/completions',
    AbortSignal.any([signal, AbortSignal.timeout(180_000)]),
    JSON.stringify({ model, messages, stream: false })
  )
  const receipt = {
    returnedModel: safeId(payload.model, gateway.apiKey),
    requestId: requestId ?? safeId(payload.id, gateway.apiKey),
    usage: readUsage(payload.usage)
  }
  const choice: unknown = Array.isArray(payload.choices) ? payload.choices[0] : undefined
  if (!isPlainRecord(choice) || !isPlainRecord(choice.message)) {
    return { ...receipt, error: '网关未返回可用的文本结果。' }
  }
  const { content, tool_calls: tools, function_call: functionCall } = choice.message
  if (functionCall || (Array.isArray(tools) && tools.length > 0)) {
    return { ...receipt, error: '收到工具调用，本次纯文本任务已拒绝执行。' }
  }
  if (choice.finish_reason != null && choice.finish_reason !== 'stop') {
    return { ...receipt, error: '模型输出被截断或受限，无法作为完整结果。' }
  }
  if (typeof content !== 'string' || !content.trim() || echoesCredential(content, gateway.apiKey)) {
    return { ...receipt, error: '未收到可展示的文本，请检查网关和模型。' }
  }
  if (content.length > 256_000) {
    return { ...receipt, error: '模型回复超出本机单条文本上限，无法继续汇总。' }
  }
  return { ...receipt, text: content.trim() }
}
