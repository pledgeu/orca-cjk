import { mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { runIsolated } from './isolation'
import { changes, prepareRepository, readSnapshotFile } from './snapshot'
import { safeOutput } from './tools'

type Project = Awaited<ReturnType<typeof prepareRepository>>
type Manifest = Project['files']
const suiteFile = /^tests\/test_[^/]+\.py$/
const importsUnittest =
  /^[ \t]*(?:from\s+unittest\s+import\b|import\s+(?:\w+\s*,\s*)*unittest\b(?!\.))/m

// Load the standard library before allowing imports from the delivered project.
const runTests = `python3 -I -B -S -c '
import contextlib, os, sys, unittest
sys.path.extend(map(os.path.abspath, (".", "src", ".deps", "tests")))
with contextlib.redirect_stdout(sys.stderr):
    top = "." if os.path.isfile("tests/__init__.py") else None
    suite = unittest.TestLoader().discover("tests", "test_*.py", top_level_dir=top)
    result = unittest.TextTestRunner(failfast=True).run(suite)
    if not result.wasSuccessful():
        sys.exit(1)
print(result.testsRun, len(result.skipped))
'`

async function hasUnittest(root: string, files: Manifest, signal: AbortSignal) {
  for (const path of files.keys()) {
    if (suiteFile.test(path)) {
      signal.throwIfAborted()
      const { buffer } = await readSnapshotFile(root, files, path)
      if (importsUnittest.test(buffer.toString('utf8'))) {
        return true
      }
    }
  }
  return false
}

async function restoreTests(project: Project, root: string, signal: AbortSignal) {
  await rm(join(root, 'tests'), { recursive: true, force: true })
  for (const path of project.files.keys()) {
    if (path.startsWith('tests/')) {
      signal.throwIfAborted()
      const { buffer, mode } = await readSnapshotFile(project.origin, project.files, path)
      const target = join(root, path)
      await mkdir(dirname(target), { recursive: true, mode: 0o700 })
      await writeFile(target, buffer, { flag: 'wx', mode })
    }
  }
}

async function checkSuite(
  project: Project,
  files: Manifest,
  original: boolean,
  signal: AbortSignal
) {
  const clean = await prepareRepository(project.root, signal, false)
  try {
    if (changes(files, clean.files).length) {
      return { error: '项目在验收期间发生变化。' }
    }
    if (original) {
      await restoreTests(project, clean.root, signal)
    }
    const result = await runIsolated(clean.root, runTests, signal)
    const counts = /^(\d+) (\d+)$/.exec(result.stdout.trim())
    if (result.exitCode !== 0 || !counts) {
      const details = safeOutput(result.stderr, clean.root).trim().slice(-900)
      return { error: details || '测试未返回有效结果。' }
    }
    const ran = Number(counts[1])
    const skipped = Number(counts[2])
    if (ran <= skipped) {
      return { error: ran ? '全部测试均已跳过。' : '未发现可运行的测试。' }
    }
    return { summary: `运行 ${ran} 项，跳过 ${skipped} 项` }
  } finally {
    await rm(clean.root, { recursive: true, force: true, maxRetries: 2 })
  }
}

export async function acceptUnittest(
  project: Project,
  files: Manifest,
  signal: AbortSignal
): Promise<{ acceptance: string; warning?: string } | undefined> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(30_000)])
  const reject = (acceptance: string) => ({
    acceptance: `独立验收未通过：${acceptance}`,
    warning: '请检查 tests 下的 unittest 用例和实现，修复后重新验证。'
  })
  try {
    const original = await hasUnittest(project.origin, project.files, deadline)
    if (!original && !(await hasUnittest(project.root, files, deadline))) {
      return
    }
    if (
      original &&
      [...project.files.keys()].some((path) => suiteFile.test(path) && !files.has(path))
    ) {
      return reject('原有测试文件被删除，请恢复。')
    }
    const replay =
      original && changes(project.files, files).some((path) => path.startsWith('tests/'))
    const reports: string[] = []
    for (const baseline of replay ? [true, false] : [false]) {
      const label = baseline ? '原始测试' : '交付测试'
      const result = await checkSuite(project, files, baseline, deadline)
      if (result.error) {
        return reject(`${label}失败。\n${result.error}`)
      }
      reports.push(`${label}${result.summary}`)
    }
    return { acceptance: `独立验收通过：unittest ${reports.join('；')}。` }
  } catch {
    signal.throwIfAborted()
    return reject(deadline.aborted ? '超过 30 秒。' : '无法核对测试快照或运行沙箱。')
  }
}
