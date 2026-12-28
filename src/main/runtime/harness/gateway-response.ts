import { assertJsonTextStructureWithinLimits } from '#shared/json-stream/json-text-structure-limit'
import {
  API_RESPONSE_JSON_LIMITS,
  readFetchResponseJsonWithinLimit
} from '#shared/network/fetch-response-body'
import type { ToolStream } from './repository/stream'
import type { CjkStep } from '#shared/orca-cjk'
import { isPlainRecord } from '#shared/validation/plain-record'

export const RESPONSE_BYTES = 4 * 1024 * 1024
export type ChatResult = Partial<
  Pick<
    CjkStep,
    | 'returnedModel'
    | 'requestId'
    | 'usage'
    | 'finishReason'
    | 'streamed'
    | 'text'
    | 'error'
    | 'errorCode'
    | 'billed'
  >
>

export function echoesCredential(value: string, key: string): boolean {
  return key.length >= 8
    ? value.includes(key)
    : value.trim() === key || value.includes(`Bearer ${key}`)
}

function unsafeReply(value: string, key: string): boolean {
  return key.length >= 4 ? value.includes(key) : echoesCredential(value, key)
}

export function safeId(value: unknown, key: string): string | undefined {
  if (typeof value !== 'string' || !value.trim() || value.length > 256 || unsafeReply(value, key)) {
    return undefined
  }
  return value.trim()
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
  const details = value.prompt_tokens_details
  const cached =
    (isPlainRecord(details) ? tokenCount(details.cached_tokens) : undefined) ??
    tokenCount(value.prompt_cache_hit_tokens)
  return input == null && output == null && total == null
    ? undefined
    : { input, output, total, cached }
}

// A credential can straddle any two events. Withhold a potential prefix until disambiguated.
function safePartial(text: string, key: string): string {
  const start = Math.max(0, text.length - key.length + 1)
  for (let i = text.indexOf(key[0], start); i !== -1; i = text.indexOf(key[0], i + 1)) {
    if (key.startsWith(text.slice(i))) {
      return text.slice(0, i)
    }
  }
  return text
}

async function* eventData(response: Response, signal: AbortSignal): AsyncGenerator<unknown> {
  if (!response.body) {
    throw new SyntaxError('Missing event stream')
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0
  let pending = ''
  let data: string[] = []
  let afterCr = false
  const abort = () => {
    void reader.cancel().catch(() => undefined)
  }
  signal.addEventListener('abort', abort, { once: true })
  try {
    while (true) {
      signal.throwIfAborted()
      const { value, done } = await reader.read()
      bytes += value?.byteLength ?? 0
      if (bytes > RESPONSE_BYTES) {
        throw new SyntaxError('Stream exceeds response size limit')
      }
      let part = decoder.decode(value, { stream: !done })
      if (!done && !part) {
        continue
      }
      if (afterCr && part.startsWith('\n')) {
        part = part.slice(1)
      }
      afterCr = part.endsWith('\r')
      const lines = part.split(/\r\n|\r|\n/)
      lines[0] = `${pending}${lines[0]}`
      pending = done ? '' : lines.pop()!
      if (done) {
        lines.push('')
      }
      for (const line of lines) {
        if (line.startsWith('data:')) {
          data.push(line.slice(5).replace(/^ /, ''))
        } else if (!line && data.length) {
          const frame = data.join('\n').trim()
          data = []
          if (frame === '[DONE]') {
            return
          }
          if (frame) {
            assertJsonTextStructureWithinLimits(frame, API_RESPONSE_JSON_LIMITS)
            yield JSON.parse(frame)
          }
        }
      }
      if (done) {
        throw new Error('Stream disconnected before [DONE]')
      }
    }
  } finally {
    signal.removeEventListener('abort', abort)
    abort()
    reader.releaseLock()
  }
}

function containsTools(message: Record<string, unknown>) {
  return (
    message.function_call != null ||
    (message.tool_calls != null &&
      (!Array.isArray(message.tool_calls) || message.tool_calls.length > 0))
  )
}

export async function readChatResponse(
  response: Response,
  key: string,
  requestId: string | undefined,
  signal: AbortSignal,
  onText?: (text: string) => void,
  onRequestId?: (id: string) => void,
  native?: ToolStream
): Promise<ChatResult> {
  const streamed = /^text\/event-stream\b/i.test(response.headers.get('content-type') ?? '')
  const frames = streamed
    ? eventData(response, signal)
    : [await readFetchResponseJsonWithinLimit<unknown>(response, RESPONSE_BYTES)]
  const receipt: ChatResult = { requestId, streamed }
  let content = ''
  let nextUpdate = 0
  let hasTools = false
  for await (const frame of frames) {
    if (!isPlainRecord(frame) || frame.error || !Array.isArray(frame.choices)) {
      throw new SyntaxError('Invalid response')
    }
    updateReceipt(receipt, frame, key, onRequestId)
    if (streamed && !frame.choices.length) {
      continue
    }
    const choice: unknown = frame.choices[0]
    if (
      !isPlainRecord(choice) ||
      (native && frame.choices.length !== 1) ||
      (streamed && choice.index != null && choice.index !== 0)
    ) {
      throw new SyntaxError('Invalid choice')
    }
    const message = streamed ? choice.delta : choice.message
    const finished = receipt.finishReason != null
    if (choice.finish_reason != null) {
      if (choice.finish_reason === 'content_filter') {
        return {
          ...receipt,
          finishReason: 'content_filter',
          errorCode: 'content_filter',
          error: '模型输出被内容策略拦截。'
        }
      }
      const reason = safeId(choice.finish_reason, key) ?? 'unknown'
      if (finished && receipt.finishReason !== reason) {
        throw new SyntaxError('Conflicting finish reasons')
      }
      receipt.finishReason = reason
    }
    if (!isPlainRecord(message)) {
      if (choice.finish_reason == null) {
        throw new SyntaxError('Missing message')
      }
      continue
    }
    if (containsTools(message)) {
      if (native && finished) {
        throw new SyntaxError('Tool call after finish')
      }
      hasTools = true
    }
    native?.append(message)
    const part = message.content
    if (part == null) {
      continue
    }
    if (typeof part !== 'string') {
      throw new SyntaxError('Non-text content')
    }
    content += part
    if (streamed && onText && !hasTools && Date.now() >= nextUpdate) {
      if (unsafeReply(content, key)) {
        throw new SyntaxError('Invalid content')
      }
      onText(safePartial(content, key))
      nextUpdate = Date.now() + 120
    }
  }
  return finishResponse(receipt, content, key, hasTools, native)
}

function finishResponse(
  receipt: ChatResult,
  content: string,
  key: string,
  hasTools: boolean,
  native?: ToolStream
): ChatResult {
  if (native && receipt.finishReason === 'tool_calls') {
    if (unsafeReply(content, key)) {
      throw new SyntaxError('Invalid tool content')
    }
    native.finish((value) => unsafeReply(value, key))
    return { ...receipt, text: content.trim() }
  }
  if (native && hasTools && receipt.finishReason !== 'length') {
    return { ...receipt, errorCode: 'tool_call', error: '工具调用未正常结束，未执行。' }
  }
  if (native && receipt.finishReason === 'stop' && !content.trim()) {
    return {
      ...receipt,
      errorCode: 'empty_response',
      error: '模型正常结束但没有返回文本或工具调用。'
    }
  }
  return finishText(receipt, content, key, !native && hasTools)
}

function updateReceipt(
  receipt: ChatResult,
  frame: Record<string, unknown>,
  key: string,
  onRequestId?: (id: string) => void
) {
  if (!receipt.requestId) {
    receipt.requestId = safeId(frame.id, key)
    if (receipt.requestId) {
      onRequestId?.(receipt.requestId)
    }
  }
  receipt.returnedModel ??= safeId(frame.model, key)
  receipt.usage = readUsage(frame.usage) ?? receipt.usage
  if (frame.billed === true) {
    receipt.billed = 'known'
  }
}

function finishText(
  receipt: ChatResult,
  content: string,
  key: string,
  hasTools: boolean
): ChatResult {
  const reason = receipt.finishReason
  if (hasTools || reason === 'tool_calls' || reason === 'function_call') {
    return { ...receipt, errorCode: 'tool_call', error: '收到工具调用，本次纯文本任务已拒绝执行。' }
  }
  if (reason === 'length') {
    const text = unsafeReply(content, key) ? undefined : content.trim()
    return { ...receipt, text, errorCode: 'length', error: '模型输出被截断，无法作为完整结果。' }
  }
  if (reason != null && reason !== 'stop') {
    return { ...receipt, errorCode: 'incomplete', error: '模型未正常结束输出。' }
  }
  if (!content.trim() || unsafeReply(content, key)) {
    return {
      ...receipt,
      errorCode: 'invalid_response',
      error: '未收到可展示的文本，请检查网关和模型。'
    }
  }
  return { ...receipt, text: content.trim() }
}
