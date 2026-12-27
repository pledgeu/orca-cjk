import { assertJsonTextStructureWithinLimits } from '#shared/json-stream/json-text-structure-limit'
import { API_RESPONSE_JSON_LIMITS } from '#shared/network/fetch-response-body'
import { isPlainRecord } from '#shared/validation/plain-record'
import { validToolArguments } from './definitions'

export type ToolCall = {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

function parseArguments(raw: string): unknown {
  assertJsonTextStructureWithinLimits(raw, API_RESPONSE_JSON_LIMITS)
  try {
    return JSON.parse(raw)
  } catch (error) {
    if (!(error instanceof SyntaxError)) {
      throw error
    }
    return undefined
  }
}

export class ToolStream {
  private readonly calls: ToolCall[] = []
  private reasoning = ''
  private state: 'pending' | 'invalid' | 'ready' = 'pending'

  private invalidate() {
    this.state = 'invalid'
  }

  append(delta: Record<string, unknown>) {
    if (this.state !== 'pending' || delta.function_call != null) {
      return this.invalidate()
    }
    if (typeof delta.reasoning_content === 'string') {
      this.reasoning += delta.reasoning_content
    }
    if (delta.tool_calls == null) {
      return
    }
    if (!Array.isArray(delta.tool_calls)) {
      return this.invalidate()
    }

    const indices = new Set<number>()
    for (const [position, part] of delta.tool_calls.entries()) {
      if (!isPlainRecord(part) || (part.type != null && part.type !== 'function')) {
        return this.invalidate()
      }
      const i = part.index ?? position
      if (typeof i !== 'number' || !Number.isInteger(i) || i < 0 || i >= 16 || indices.has(i)) {
        return this.invalidate()
      }
      indices.add(i)
      const call = (this.calls[i] ??= {
        id: '',
        type: 'function',
        function: { name: '', arguments: '' }
      })
      if (part.id != null) {
        if (typeof part.id !== 'string') {
          return this.invalidate()
        }
        call.id += part.id
      }
      if (part.function != null) {
        if (!isPlainRecord(part.function)) {
          return this.invalidate()
        }
        const data = part.function
        for (const field of ['name', 'arguments'] as const) {
          const value = data[field]
          if (value == null) {
            continue
          }
          if (typeof value !== 'string') {
            return this.invalidate()
          }
          call.function[field] += value
        }
      }
    }
  }

  finish(unsafe: (value: string) => boolean) {
    if (unsafe(this.reasoning)) {
      throw new SyntaxError('Invalid tool content')
    }
    const ids = new Set<string>()
    for (const call of this.calls) {
      if (!call) {
        this.invalidate()
        continue
      }
      const {
        id,
        function: { name, arguments: raw }
      } = call
      const args = parseArguments(raw)
      if (
        unsafe(id) ||
        unsafe(name) ||
        unsafe(raw) ||
        (isPlainRecord(args) &&
          Object.values(args).some((value) => typeof value === 'string' && unsafe(value)))
      ) {
        throw new SyntaxError('Invalid tool content')
      }
      if (!id.trim() || id.length > 512 || ids.has(id) || !validToolArguments(name, args)) {
        this.invalidate()
      }
      ids.add(id)
    }
    if (this.state === 'pending' && this.calls.length) {
      this.state = 'ready'
    }
  }

  assistant(content: string) {
    if (this.state !== 'ready') {
      throw new SyntaxError('Invalid tool calls')
    }
    return {
      role: 'assistant' as const,
      content,
      tool_calls: this.calls,
      reasoning_content: this.reasoning || undefined
    }
  }
}
