import { isPlainRecord } from '#shared/validation/plain-record'

export type ToolCall = {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

export class ToolStream {
  private readonly calls: ToolCall[] = []
  private reasoning = ''
  private malformed = false

  invalidate() {
    this.malformed = true
  }

  append(delta: Record<string, unknown>) {
    if (typeof delta.reasoning_content === 'string') {
      this.reasoning += delta.reasoning_content
    }
    if (delta.function_call != null) {
      throw new SyntaxError('Legacy function call')
    }
    if (delta.tool_calls == null) {
      return
    }
    if (!Array.isArray(delta.tool_calls)) {
      throw new SyntaxError('Invalid tool call')
    }
    for (const [position, part] of delta.tool_calls.entries()) {
      if (!isPlainRecord(part) || (part.type != null && part.type !== 'function')) {
        throw new SyntaxError('Invalid function')
      }
      const i = part.index ?? position
      if (typeof i !== 'number' || !Number.isInteger(i) || i < 0 || i >= 16) {
        throw new SyntaxError('Invalid tool index')
      }
      const call = (this.calls[i] ??= {
        id: '',
        type: 'function',
        function: { name: '', arguments: '' }
      })
      if (typeof part.id === 'string') {
        call.id += part.id
      }
      if (part.function != null) {
        if (!isPlainRecord(part.function)) {
          throw new SyntaxError('Invalid function data')
        }
        const data = part.function
        if (typeof data.name === 'string') {
          call.function.name += data.name
        }
        if (typeof data.arguments === 'string') {
          call.function.arguments += data.arguments
        }
      }
    }
  }

  validate() {
    if (
      this.malformed ||
      !this.calls.length ||
      new Set(this.calls.map((c) => c.id)).size !== this.calls.length
    ) {
      throw new SyntaxError('Missing or duplicate calls')
    }
    for (const c of this.calls) {
      if (!c || !c.id || c.id.length > 512 || !c.function.name || !c.function.arguments) {
        throw new SyntaxError('Incomplete tool call')
      }
    }
    return this.calls
  }

  assistant(content: string) {
    return {
      role: 'assistant' as const,
      content,
      tool_calls: this.validate(),
      reasoning_content: this.reasoning || undefined
    }
  }
}
