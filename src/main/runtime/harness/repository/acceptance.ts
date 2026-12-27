import { mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { runIsolated } from './isolation'
import { changes, prepareRepository, readSnapshotFile } from './snapshot'
import { safeOutput } from './tools'

type Project = Awaited<ReturnType<typeof prepareRepository>>
type Manifest = Project['files']
const suiteFile = /^tests\/test_[^/]+\.py$/
const importsUnittest =
  /^[ \t]*(?:from\s+unittest(?:\.(?:case|async_case|suite))?\s+import\b|import\s+(?:[\w.]+\s*,\s*)*unittest\b(?!\.mock\b))/m

function usesUnittest(source: string) {
  if (!importsUnittest.test(source)) {
    return false
  }
  // Pytest suites can import unittest just for mocks or decorators.
  return (
    /\b(?:TestCase|FunctionTestCase|IsolatedAsyncioTestCase|TestSuite|load_tests)\b/.test(source) ||
    !/\b(?:pytest|mock)\b|^(?:async\s+)?def\s+test_\w+\b/m.test(source)
  )
}

// Keep the receipt on a non-inherited descriptor, separate from project and subprocess output.
const runTests = `python3 -I -B -S -c '
import os, sys, unittest
receipt = os.fdopen(os.dup(1), "w")
os.dup2(2, 1)

class Result(unittest.TestResult):
    passed = subpassed = 0
    error = "Error"
    def addError(self, test, err):
        if not self.errors:
            self.error = err[0].__name__
        super().addError(test, err)
    def addSuccess(self, test):
        self.passed += 1
    def addSubTest(self, test, subtest, err):
        if err is None:
            self.subpassed += 1
        super().addSubTest(test, subtest, err)

sys.path.extend(map(os.path.abspath, (".", "src", ".deps", "tests")))
top = "." if os.path.isfile("tests/__init__.py") else None
suite = unittest.TestLoader().discover("tests", "test_*.py", top_level_dir=top)
result = Result()
suite.run(result)
if not result.wasSuccessful():
    failures = result.errors or result.failures
    if failures:
        test = failures[0][0]
        error = result.error if result.errors else "AssertionError"
        print("CJK-FAIL", error, test.id().split()[0], file=receipt, flush=True)
    sys.exit(1)
print("CJK-OK", result.testsRun, result.passed, result.subpassed, len(result.skipped), file=receipt, flush=True)
'`

async function hasUnittest(root: string, files: Manifest, signal: AbortSignal) {
  for (const path of files.keys()) {
    if (suiteFile.test(path)) {
      signal.throwIfAborted()
      const { buffer } = await readSnapshotFile(root, files, path)
      if (usesUnittest(buffer.toString('utf8'))) {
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
    const receipt = result.stdout.trim()
    const counts = /^CJK-OK (\d+) (\d+) (\d+) (\d+)$/.exec(receipt)
    if (result.exitCode !== 0 || !counts) {
      const failure = /^CJK-FAIL ([\p{L}\p{N}_.]{1,80}) ([\p{L}\p{N}_.]{1,240})$/u.exec(receipt)
      return {
        error: failure
          ? safeOutput(`${failure[1]} · ${failure[2]}`, clean.root)
          : '未收到有效测试结果，请检查用例及导入。'
      }
    }
    const [, ran, passed, subpassed, skipped] = counts.map(Number)
    if (!ran || !(passed || subpassed)) {
      return {
        error: skipped
          ? '全部测试均已跳过或没有成功用例。'
          : '未发现可运行的测试或用例均为预期失败。'
      }
    }
    const subtests = subpassed ? `，子用例通过 ${subpassed} 项` : ''
    return { summary: `运行 ${ran} 项，成功 ${passed} 项${subtests}，跳过 ${skipped} 项` }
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
