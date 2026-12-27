import { join } from 'node:path'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../../worker-threads/worker-thread-entry-path'
import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import { DocumentError, validateText } from './document-validation'

export type ProgramInput = {
  code: string
  files: ReadonlyMap<string, string>
  verify: boolean
}

export type ProgramResult = {
  writes: Map<string, string>
  reads: string[]
  log: string
  assertions: number
}

export async function runProgram(
  code: string,
  files: ReadonlyMap<string, string>,
  signal: AbortSignal,
  verify: boolean
): Promise<ProgramResult> {
  signal.throwIfAborted()
  if (
    Buffer.byteLength(code) > 128 * 1024 ||
    !code.trim() ||
    code.includes('\0') ||
    !code.isWellFormed()
  ) {
    throw new DocumentError('请提供有效的 JavaScript，最多 128 KiB。')
  }
  const path = __filename.endsWith('.ts')
    ? join(__dirname, 'program-worker-entry.ts')
    : resolveWorkerThreadEntryPath(
        currentWorkerEntryLayout(__dirname),
        'workspace-program-worker-entry.js'
      )
  const worker = spawnWorkerThread(path, {
    name: 'orca-workspace-program',
    workerData: { code, files, verify } satisfies ProgramInput,
    env: {},
    resourceLimits: { maxOldGenerationSizeMb: 96 }
  })

  const { promise, resolve, reject } = Promise.withResolvers<ProgramResult | { error: string }>()
  const abort = () => reject(signal.reason)
  const crash = () => reject(new DocumentError('隔离程序运行失败，可能已超出内存上限。'))
  const timeout = setTimeout(() => reject(new DocumentError('程序运行超时。')), 4000)
  signal.addEventListener('abort', abort, { once: true })
  worker.once('error', crash)
  worker.once('exit', crash)
  worker.once('message', resolve)
  try {
    const result = await promise
    if ('error' in result) {
      validateText('error.txt', result.error)
      throw new DocumentError(result.error)
    }
    return result
  } finally {
    signal.removeEventListener('abort', abort)
    clearTimeout(timeout)
    await worker.terminate()
  }
}
