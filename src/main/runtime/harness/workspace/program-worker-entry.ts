import { parentPort, workerData } from 'node:worker_threads'
import variant from '@jitl/quickjs-singlefile-cjs-release-sync'
import {
  newQuickJSWASMModuleFromVariant,
  type QuickJSContext,
  type QuickJSHandle,
  type VmFunctionImplementation
} from 'quickjs-emscripten-core'
import { csvRows, DOCUMENT_BYTES, DocumentError } from './document-validation'
import type { ProgramInput, ProgramResult } from './program'

const LOG_BYTES = 16 * 1024

// Only fixed-arity calls cross the WASM boundary. Object formatting runs inside QuickJS.
const install = String.raw`(host => {
  const {parse, stringify} = JSON
  const Trace = Error
  const text = String
  const slice = Function.call.bind(String.prototype.slice)
  const api = {
    list: () => parse(host.list()),
    read: name => host.read(name),
    csv: name => parse(host.csv(name)),
    table(name, numbers = []) {
      const [columns, ...rows] = parse(host.csv(name))
      if (columns.includes('') || new Set(columns).size !== columns.length) throw Error('Expected unique nonempty column names')
      if (!Array.isArray(numbers) || numbers.some(n => !columns.includes(n))) throw Error('Specify numeric column names as an array')
      return rows.map((row, i) => Object.fromEntries(columns.map((key, j) => {
        const cell = row[j]
        if (!numbers.includes(key)) return [key, cell]
        if (!/^[+-]?\d+(?:\.\d+)?$/.test(cell) || !Number.isFinite(+cell) || Math.abs(+cell) > Number.MAX_SAFE_INTEGER) {
          throw Error('Expected a number in ' + name + ', row ' + (i+2) + ', column ' + key + '. Use csv() for blanks or large integers.')
        }
        return [key, +cell]
      })))
    },
    write: (name, content) => host.write(name, content),
    assert: (condition, message) => host.assert(condition, message, condition === true ? '' : slice(new Trace().stack || '', 0, 512)),
    console: Object.freeze({
      log(...args) {
        host.log(args.map(x => typeof x === 'object' ? stringify(x) : text(x)).join(' '))
      }
    }),
    toCsv(rows) {
      const field = (x, index, row) => {
        const s = text(x ?? '')
        if (!s && row.length === 1) return '""'
        return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s
      }
      return rows.map(row => row.map(field).join(',')).join('\r\n')
    }
  }
  for (const [name, value] of Object.entries(api)) {
    Object.defineProperty(globalThis, name, {value})
  }
  return error => {
    const message = slice(text(error), 0, 384)
    const trace = error && typeof error.stack === 'string' ? slice(error.stack, 0, 256) : ''
    return trace ? message + '\n' + trace : message
  }
})`

function readText(vm: QuickJSContext, handle: QuickJSHandle, max: number): string {
  if (vm.typeof(handle) !== 'string') {
    throw new DocumentError('文件名和内容必须是字符串。')
  }
  const length = vm.getProp(handle, 'length').consume((value) => vm.getNumber(value))
  if (length > max) {
    throw new DocumentError('文件名、文档或日志过长。')
  }
  const text = vm.getString(handle)
  // Emscripten C strings truncate NUL and replace unpaired surrogates.
  if (!vm.newString(text).consume((copy) => vm.eq(handle, copy))) {
    throw new DocumentError('请使用有效 UTF-8 文本，不含空字符。')
  }
  return text
}

function execute(vm: QuickJSContext, { code, files, verify }: ProgramInput): ProgramResult {
  const reads = new Set<string>()
  const writes = new Map<string, string>()
  const lines: string[] = []
  let logBytes = 0
  let outputBytes = 0
  let assertions = 0
  let failure: string | undefined
  const deadline = performance.now() + 2000
  vm.runtime.setInterruptHandler(() => failure !== undefined || performance.now() > deadline)
  using host = vm.newObject()
  function bind(name: string, implementation: VmFunctionImplementation<QuickJSHandle>) {
    using fn = vm.newFunction(name, function (...args) {
      try {
        return implementation.apply(this, args)
      } catch (error) {
        // A guest catch block must never turn a failed assertion or a forbidden write into success.
        failure ??= error instanceof DocumentError ? error.message : '程序调用失败。'
        throw new Error(failure)
      }
    })
    vm.setProp(host, name, fn)
  }

  function read(handle: QuickJSHandle) {
    const name = readText(vm, handle, 255)
    const content = files.get(name)
    if (content === undefined) {
      throw new DocumentError('只能读取 list() 列出的文件，请使用完整文件名。')
    }
    reads.add(name)
    return content
  }

  bind('list', () => vm.newString(JSON.stringify([...files.keys()])))
  bind('read', (name) => vm.newString(read(name)))
  bind('csv', (name) => vm.newString(JSON.stringify([...csvRows(read(name))])))
  bind('write', (file, body) => {
    if (verify) {
      throw new DocumentError('复核时禁止写入文件。')
    }
    const name = readText(vm, file, 255)
    const content = readText(vm, body, DOCUMENT_BYTES)
    const size = Buffer.byteLength(content)
    outputBytes += size - Buffer.byteLength(writes.get(name) ?? '')
    if (
      size > DOCUMENT_BYTES ||
      outputBytes > 512 * 1024 ||
      (!writes.has(name) && writes.size >= 8)
    ) {
      throw new DocumentError('最多写入 8 个文档，单个不超过 256 KiB，合计不超过 512 KiB。')
    }
    writes.set(name, content)
  })
  bind('log', (line) => {
    const text = readText(vm, line, LOG_BYTES)
    logBytes += Buffer.byteLength(text) + (lines.length ? 1 : 0)
    if (logBytes > LOG_BYTES) {
      throw new DocumentError('程序日志不能超过 16 KiB。')
    }
    lines.push(text)
  })
  bind('assert', (condition, message, stack) => {
    if (!vm.eq(condition, vm.true)) {
      const positions = readText(vm, stack, 512).match(/program\.js:\d+(?::\d+)?/g)
      const trace = positions ? `\n${positions.slice(0, 3).join(' ← ')}` : ''
      const detail = (vm.typeof(message) === 'string' ? readText(vm, message, 512) : '') + trace
      if (vm.typeof(condition) !== 'boolean') {
        throw new DocumentError(
          `断言参数类型为 ${vm.typeof(condition)}，需要布尔值。对匹配结果用 Boolean(result) 或 result !== null。请只修订相关表达式。原说明：${detail}`
        )
      }
      throw new DocumentError(detail ? `断言失败：${detail}` : '断言失败。')
    }
    assertions++
  })

  using setup = vm.unwrapResult(vm.evalCode(install))
  using format = vm.unwrapResult(vm.callFunction(setup, vm.undefined, host))
  using result = vm.evalCode(code, 'program.js', { type: 'global', strict: true })
  if (failure !== undefined) {
    throw new DocumentError(failure)
  }
  if (performance.now() > deadline) {
    throw new DocumentError('程序运行超时。')
  }
  if (result.error) {
    using detail = vm.callFunction(format, vm.undefined, result.error)
    const message = detail.error ? '无法执行。' : vm.getString(detail.value)
    throw new DocumentError(`程序错误：${message}`)
  }
  const state = vm.getPromiseState(result.value)
  if (state.type === 'rejected') {
    state.error.dispose()
  } else if (state.type === 'fulfilled' && !state.notAPromise) {
    state.value.dispose()
  }
  if (vm.runtime.hasPendingJob() || state.type !== 'fulfilled' || !state.notAPromise) {
    throw new DocumentError('请仅使用同步 JavaScript。')
  }
  return { reads: [...reads], writes, assertions, log: lines.join('\n') }
}

async function run(input: ProgramInput) {
  const engine = await newQuickJSWASMModuleFromVariant(variant)
  using runtime = engine.newRuntime({
    memoryLimitBytes: 32 * 1024 * 1024,
    maxStackSizeBytes: 512 * 1024
  })
  using vm = runtime.newContext()
  return execute(vm, input)
}

void run(workerData).then(
  (result) => parentPort?.postMessage(result),
  (error) =>
    parentPort?.postMessage({
      error: error instanceof DocumentError ? error.message : '隔离程序执行失败，请简化代码后重试。'
    })
)
