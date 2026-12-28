import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, mkdtemp, open, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { readNodeFileHandleWithinLimit } from '#shared/file-content/node-bounded-file-reader'
import { mapWithConcurrencyUntilFailure } from '#shared/concurrency/map-with-concurrency'
import { repositorySensitive } from './secrets'
import { runIsolated } from './isolation'

const ignore = new Set([
  '.git',
  '.cjk-runtime',
  'node_modules',
  '.venv',
  'venv',
  '__pycache__',
  '.mypy_cache',
  '.pytest_cache',
  '.ruff_cache',
  '.cache',
  'coverage',
  'dist',
  'out',
  'build',
  'target',
  '.next',
  '.DS_Store'.toLowerCase()
])
const hidden = new Set([
  '.gitignore',
  '.gitattributes',
  '.editorconfig',
  '.github',
  '.dockerignore',
  '.prettierrc',
  '.eslintrc',
  '.deps'
])
const sensitive =
  /(?:^|[._-])(?:credentials?|secrets?|tokens?|passwords?|id_rsa|id_ed25519|keychains?|api[_-]?key|env)(?:[._-]|$)|\.(?:key|pem|p12|pfx|kdbx)$/i
const FILE_LIMIT = 16 * 1024 * 1024
type Manifest = Map<string, string>
const tooLarge = '代码项目过大，单文件限 16 MiB，合计 768 MiB，最多 100,000 个条目。'

async function regularFile(path: string) {
  const original = await lstat(path)
  if (!original.isFile() || original.nlink !== 1 || (await realpath(path)) !== path) {
    throw new Error('只支持普通项目文件。')
  }
  if (original.size > FILE_LIMIT) {
    throw new Error(tooLarge)
  }
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const current = await handle.stat()
    if (original.ino !== current.ino || original.dev !== current.dev || current.nlink !== 1) {
      throw new Error('项目文件已变更。')
    }
    const { buffer } = await readNodeFileHandleWithinLimit(handle, FILE_LIMIT, {
      regularFileOnly: true
    })
    const after = await handle.stat()
    if (after.ctimeMs !== original.ctimeMs || buffer.length !== after.size) {
      throw new Error('复制时文件已变更。')
    }
    return { buffer, mode: original.mode & 0o111 ? 0o700 : 0o600 }
  } finally {
    await handle.close()
  }
}

function fingerprint(buffer: Buffer, mode: number) {
  return createHash('sha256').update(String(mode)).update(buffer).digest('hex')
}

export async function readSnapshotFile(root: string, files: Manifest, path: string) {
  const expected = files.get(path)
  if (!expected) {
    throw new Error('文件不在项目快照中。')
  }
  const file = await regularFile(join(root, path))
  if (fingerprint(file.buffer, file.mode) !== expected) {
    throw new Error('项目文件已变更。')
  }
  return file
}

function exclude(name: string) {
  const key = name.normalize('NFKC').toLowerCase()
  return (
    ignore.has(key) ||
    key.startsWith('cjk-code-') ||
    key.startsWith('cjk-result-') ||
    (key.startsWith('.') && !hidden.has(key)) ||
    sensitive.test(key)
  )
}

function hasSecret(data: Buffer) {
  if (data.includes(0)) {
    return false
  }
  const text = data.toString('utf8')
  for (let i = 0; i < text.length; i += 4096) {
    const part = text.slice(i, i + 4608)
    if (repositorySensitive(part)) {
      return true
    }
  }
  return false
}

export async function snapshot(root: string, signal: AbortSignal, dest?: string, initial = false) {
  return scan(root, signal, dest, initial, false)
}

export async function sampleWorkingFiles(root: string, signal: AbortSignal) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(1000)])
  try {
    return (await scan(root, deadline, undefined, false, true)).files
  } catch {
    signal.throwIfAborted()
    return undefined
  }
}

async function scan(
  root: string,
  signal: AbortSignal,
  dest: string | undefined,
  initial: boolean,
  sample: boolean
) {
  const files: Manifest = new Map()
  let count = 0
  let bytes = 0
  let omitted = 0
  // An offline Python wheel can contain token.py (e.g. Pygments). Never import it from the original workspace.
  function installedModule(dir: string, name: string) {
    return !initial && name === 'token.py' && dir.startsWith(join(root, '.deps') + sep)
  }
  async function walk(dir: string, depth: number) {
    signal.throwIfAborted()
    if (depth > 64 || (await realpath(dir)) !== dir) {
      throw new Error('项目目录无效。')
    }
    const children = await readdir(dir, { withFileTypes: true })
    count += children.length
    if (count > (sample ? 1000 : 100_000)) {
      throw new Error(tooLarge)
    }
    const paths: string[] = []
    for (const child of children) {
      signal.throwIfAborted()
      const name = child.name
      if (
        (sample && dir === root && name === '.deps') ||
        (exclude(name) && !(child.isFile() && installedModule(dir, name))) ||
        child.isSymbolicLink() ||
        !name.isWellFormed() ||
        /[\p{Cc}\p{Cf}]/u.test(name)
      ) {
        omitted++
        continue
      }
      const path = join(dir, name)
      if (child.isDirectory()) {
        await walk(path, depth + 1)
      } else if (child.isFile()) {
        paths.push(path)
      }
    }
    await mapWithConcurrencyUntilFailure(paths, 6, async (path) => {
      signal.throwIfAborted()
      const { buffer, mode } = await regularFile(path)
      bytes += buffer.length
      if (bytes > (sample ? 16 : 768) * 1024 * 1024) {
        throw new Error(tooLarge)
      }
      if (initial && hasSecret(buffer)) {
        omitted++
        return
      }
      const key = relative(root, path)
      files.set(key, fingerprint(buffer, mode))
      if (dest) {
        const target = join(dest, key)
        await mkdir(dirname(target), { recursive: true, mode: 0o700 })
        if ((await realpath(dirname(target))) !== dirname(target)) {
          throw new Error('保存路径无效。')
        }
        await writeFile(target, buffer, { flag: 'wx', mode })
      }
    })
  }
  await walk(root, 0)
  return { files, omitted }
}

export function changes(before: Manifest, after: Manifest) {
  return [...new Set([...before.keys(), ...after.keys()])]
    .filter((path) => before.get(path) !== after.get(path))
    .sort()
}

export async function prepareRepository(source: string, signal: AbortSignal, initial = true) {
  if (process.platform !== 'darwin') {
    throw new Error('本机代码任务需要 macOS。')
  }
  const origin = await realpath(source)
  if (origin === homedir() || dirname(origin) === origin || origin !== resolve(source)) {
    throw new Error('请使用本机项目子目录。')
  }
  const identity = await lstat(origin)
  const temp = await realpath(tmpdir())
  if (temp === origin || temp.startsWith(`${origin}/`)) {
    throw new Error('不能选择临时目录的父目录。')
  }
  const root = await mkdtemp(join(temp, 'cjk-work-'))
  try {
    const { files, omitted } = await snapshot(origin, signal, root, initial)
    if (!files.size) {
      throw new Error('未找到可用源码。')
    }
    await mkdir(join(root, '.cjk-runtime'), { mode: 0o700 })
    const result = await runIsolated(
      root,
      !initial
        ? 'git init -q'
        : "git init -q && mkdir -p .git/info && printf '/.cjk-runtime/\\n/.deps/\\n' > .git/info/exclude && git -c core.compression=1 add -A && git -c user.name=cjk -c user.email=cjk@example.invalid commit --allow-empty -qm base",
      signal,
      { timeoutMs: 120_000 }
    )
    if (result.exitCode !== 0) {
      throw new Error('无法建立隔离 Git 仓库。')
    }
    return { root, origin, files, omitted, identity }
  } catch (e) {
    await rm(root, { recursive: true, force: true })
    throw e
  }
}

export async function saveRepository(
  project: Awaited<ReturnType<typeof prepareRepository>>,
  verified: Manifest,
  signal: AbortSignal
) {
  const { root, origin: source, identity } = project
  async function sameProject() {
    const current = await lstat(source)
    if (
      current.dev !== identity.dev ||
      current.ino !== identity.ino ||
      (await realpath(source)) !== source
    ) {
      throw new Error('工作区已移动。')
    }
  }
  await sameProject()
  const output = await mkdtemp(join(source, 'cjk-code-'))
  const created = await lstat(output)
  try {
    await sameProject()
    const result = await snapshot(root, signal, output)
    signal.throwIfAborted()
    if (
      changes(verified, result.files).length ||
      changes(verified, (await snapshot(output, signal)).files).length
    ) {
      throw new Error('代码在测试后被更改。')
    }
    signal.throwIfAborted()
    await sameProject()
    return output
  } catch (e) {
    const current = await lstat(output).catch(() => undefined)
    if (
      current &&
      created.ino === current.ino &&
      created.dev === current.dev &&
      (await realpath(output)) === output
    ) {
      await rm(output, { recursive: true, force: true })
    }
    throw e
  }
}
