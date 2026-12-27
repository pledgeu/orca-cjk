import { constants, type Stats } from 'node:fs'
import { lstat, mkdtemp, open, realpath, rmdir, unlink } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { normalizeRuntimePathForLocalPlatform } from '#shared/file-access/cross-platform-path'
import { readNodeFileHandleWithinLimit } from '#shared/file-content/node-bounded-file-reader'
import {
  DOCUMENT_BYTES,
  DocumentError,
  validateName,
  validateOutput,
  validateText
} from './document-validation'

export { validateOutput }

export type WorkspaceDocuments = {
  readonly names: string[]
  read(name: string): string
  save(files: ReadonlyMap<string, string>, signal: AbortSignal): Promise<string>
}

type Entry = { path: string; stats: Stats }
type Output = Entry & { content: string }
const READ_ONLY = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)

function requireUnique(names: string[]): void {
  if (new Set(names.map((name) => name.normalize('NFKC').toUpperCase())).size !== names.length) {
    throw new DocumentError('文档名称重复，请避免仅有大小写或字符形式不同的名称。')
  }
}

function selectedPath(path: string): string {
  if (
    typeof path !== 'string' ||
    !path.isWellFormed() ||
    !isAbsolute(path) ||
    resolve(path) !== path ||
    /^\\\\[?.]\\/.test(path)
  ) {
    throw new DocumentError('请选择本机上的普通文档。')
  }
  validateName(basename(path))
  // macOS file pickers and temporary directories may use these system aliases.
  return process.platform === 'darwin' && /^\/(?:tmp|var|etc)\//.test(path)
    ? join('/private', path)
    : path
}

function checkIdentity(expected: Stats, current: Stats): void {
  if (expected.dev !== current.dev || expected.ino !== current.ino) {
    throw new DocumentError('文件或目录已变更，请重新选择。')
  }
}

async function verifyEntry({ path, stats }: Entry): Promise<void> {
  const actual = await realpath(path)
  const current = await lstat(path)
  checkIdentity(stats, current)
  if (
    normalizeRuntimePathForLocalPlatform(actual, process.platform) !==
      normalizeRuntimePathForLocalPlatform(path, process.platform) ||
    !(current.isDirectory() || (current.isFile() && current.nlink === 1))
  ) {
    throw new DocumentError('请使用普通文件和目录，不能包含链接。')
  }
}

async function directory(path: string): Promise<Entry> {
  const entry = { path, stats: await lstat(path) }
  if (!entry.stats.isDirectory()) {
    throw new DocumentError('请选择同一目录下的文档，不要使用符号链接。')
  }
  await verifyEntry(entry)
  return entry
}

async function readDocument(path: string, root: Entry, remaining: number, expected?: Stats) {
  const stats = await lstat(path)
  if (expected) {
    checkIdentity(expected, stats)
  }
  if (!stats.isFile() || stats.nlink !== 1) {
    throw new DocumentError('请选择普通文档，不要使用链接或设备文件。')
  }
  if (stats.size > remaining) {
    throw new DocumentError('所选文档总大小不能超过 256 KiB。')
  }
  await verifyEntry(root)
  const handle = await open(path, READ_ONLY)
  try {
    checkIdentity(stats, await handle.stat())
    await verifyEntry({ path, stats })
    const { buffer } = await readNodeFileHandleWithinLimit(handle, remaining, {
      regularFileOnly: true
    })
    const after = await handle.stat()
    if (stats.ctimeMs !== after.ctimeMs || after.size !== buffer.length || after.nlink !== 1) {
      throw new DocumentError('文档读取过程中发生变更，请重新选择。')
    }
    await verifyEntry({ path, stats })
    return buffer
  } finally {
    await handle.close()
  }
}

function checkCancelled(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new DOMException('已取消保存。', 'AbortError')
  }
}

async function discard(dir: Entry, created: Output[]): Promise<void> {
  // Never recursively delete a directory the user could have changed during a save.
  for (const file of created) {
    const saved = await readDocument(file.path, dir, DOCUMENT_BYTES, file.stats)
    if (saved.equals(Buffer.from(file.content).subarray(0, saved.length))) {
      await unlink(file.path)
    }
  }
  await verifyEntry(dir)
  await rmdir(dir.path)
}

export function validateOutputs(outputs: [string, string][]) {
  if (outputs.length < 1 || outputs.length > 8) {
    throw new DocumentError('每次可保存 1 至 8 个输出文档。')
  }
  let total = 0
  for (const [name, content] of outputs) {
    validateOutput(name, content)
    total += Buffer.byteLength(content)
  }
  requireUnique(outputs.map(([name]) => name))
  if (total > 512 * 1024) {
    throw new DocumentError('输出文档总大小不能超过 512 KiB。')
  }
}

async function saveDocuments(root: Entry, files: ReadonlyMap<string, string>, signal: AbortSignal) {
  checkCancelled(signal)
  const outputs = [...files]
  validateOutputs(outputs)
  let dir: Entry | undefined
  const created: Output[] = []
  try {
    await verifyEntry(root)
    checkCancelled(signal)
    dir = await directory(await mkdtemp(join(root.path, 'cjk-result-')))
    for (const [name, content] of outputs) {
      await verifyEntry(root)
      await verifyEntry(dir)
      checkCancelled(signal)
      const path = join(dir.path, name)
      const handle = await open(path, 'wx', 0o600)
      try {
        const file = { path, stats: await handle.stat(), content }
        created.push(file)
        await verifyEntry(file)
        await verifyEntry(dir)
        await handle.writeFile(content, { signal })
        await handle.sync()
      } finally {
        await handle.close()
      }
    }
    for (const file of created) {
      checkCancelled(signal)
      const saved = await readDocument(file.path, dir, DOCUMENT_BYTES, file.stats)
      if (!saved.equals(Buffer.from(file.content))) {
        throw new DocumentError('保存后的文档内容与原文不符。')
      }
    }
    await verifyEntry(dir)
    await verifyEntry(root)
    checkCancelled(signal)
    return dir.path
  } catch {
    if (dir) {
      await discard(dir, created).catch(() => {})
    }
    checkCancelled(signal)
    throw new DocumentError('保存失败，请检查写入权限及文档或目录是否变更。')
  }
}

export async function openDocuments(
  paths: string[],
  linkedNames?: (firstDocument: string) => string[]
): Promise<WorkspaceDocuments> {
  if (!Array.isArray(paths) || paths.length < 1 || paths.length > 12) {
    throw new DocumentError('请选择 1 至 12 个文档。')
  }
  const selected = Array.from(paths, selectedPath)
  const folder = dirname(selected[0])
  if (selected.some((path) => dirname(path) !== folder)) {
    throw new DocumentError('请选择同一目录下的文档。')
  }
  requireUnique(selected.map((path) => basename(path)))

  const snapshot = new Map<string, string>()
  let root: Entry
  try {
    root = await directory(folder)
    let remaining = DOCUMENT_BYTES
    async function read(path: string) {
      const buffer = await readDocument(path, root, remaining)
      remaining -= buffer.length
      const name = basename(path)
      const content = new TextDecoder('utf-8', { fatal: true }).decode(buffer)
      validateText(name, content)
      snapshot.set(name, content)
      return content
    }
    const first = await read(selected[0])
    // Resolve links from the exact bytes retained for the model, without reopening the task.
    const linked = linkedNames?.(first) ?? []
    if (selected.length + linked.length > 12) {
      throw new DocumentError('含 TASK.md 在内最多可选 12 个文档。')
    }
    for (const name of linked) {
      validateName(name)
      selected.push(join(folder, name))
    }
    requireUnique(selected.map((path) => basename(path)))
    for (const path of selected.slice(1)) {
      await read(path)
    }
    await verifyEntry(root)
  } catch (error) {
    if (error instanceof DocumentError) {
      throw error
    }
    if (linkedNames && error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      throw new DocumentError('请确认工作区根目录中有 TASK.md 和它链接的全部文件。')
    }
    throw new DocumentError('无法读取文档，请检查文件权限和 UTF-8 编码。')
  }
  return {
    get names() {
      return [...snapshot.keys()]
    },
    read(name) {
      const content = snapshot.get(name)
      if (content === undefined) {
        throw new DocumentError('只能读取已选择的文档，请使用完整文件名。')
      }
      return content
    },
    save(files, signal) {
      return saveDocuments(root, files, signal)
    }
  }
}
