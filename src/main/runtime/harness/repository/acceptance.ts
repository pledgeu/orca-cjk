import { mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { runIsolated } from './isolation'
import { changes, prepareRepository, readSnapshotFile } from './snapshot'
import { safeOutput } from './tools'

type Project = Awaited<ReturnType<typeof prepareRepository>>
type Manifest = Project['files']
type Runner = 'unittest' | 'pytest' | 'load_tests'

const suiteFile = /^tests\/(?:[^/]+\/)*(?:test_[^/]+|[^/]+_test)\.py$/
const testPackage = /^tests\/(?:[^/]+\/)*__init__\.py$/
const pytestPath = '.deps/pytest/__init__.py'
const pytestTest =
  /^[ \t]*(?:from\s+pytest\b|import\s+(?:[\w.]+\s*,\s*)*pytest\b)|^(?:async\s+)?def\s+test_\w+\b|^class\s+Test\w*\s*[:(]/m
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
const start = `python3 -I -B -S -c '
import os, sys, unittest
receipt = os.fdopen(os.dup(1), "w")
os.dup2(2, 1)
sys.path.extend(map(os.path.abspath, (".", "src", ".deps", "tests")))
`

const runTests = `${start}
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

class Hooks(unittest.TestLoader):
    def _match_path(self, path, full_path, pattern):
        if not super()._match_path(path, full_path, pattern):
            return False
        with open(full_path, "rb") as source:
            return b"load_tests" in source.read()

    def loadTestsFromModule(self, module, *, pattern=None):
        if not callable(getattr(module, "load_tests", None)):
            return self.suiteClass()
        return unittest.TestLoader().loadTestsFromModule(module, pattern=pattern)

loader = Hooks if len(sys.argv) > 1 else unittest.TestLoader
result = Result()
# Python 3.12 discovery descends into packages only. Start a new root for each namespace.
for root, _, names in os.walk("tests"):
    if root != "tests" and "__init__.py" in names:
        continue
    top = "." if root == "tests" and "__init__.py" in names else None
    modules = set(sys.modules)
    previous = sys.path[:]
    suite = loader().discover(root, "test_*.py", top_level_dir=top)
    suite.run(result)
    sys.path[:] = previous
    for name in set(sys.modules) - modules:
        path = getattr(sys.modules[name], "__file__", None)
        if isinstance(path, str) and os.path.abspath(path).startswith(os.path.abspath(root) + os.sep):
            sys.modules.pop(name)
if not result.wasSuccessful():
    failures = result.errors or result.failures
    if failures:
        test = failures[0][0]
        error = result.error if result.errors else "AssertionError"
        print("CJK-FAIL", error, test.id().split()[0], file=receipt, flush=True)
    sys.exit(1)
print("CJK-OK", result.testsRun, result.passed, result.subpassed, len(result.skipped), file=receipt, flush=True)
'`

const runPytest = `${start}
try:
    import pytest
except ImportError as exc:
    print("CJK-FAIL", type(exc).__name__, exc.name or "pytest", file=receipt, flush=True)
    sys.exit(1)

class Count:
    def __init__(self):
        self.ran, self.passed, self.skipped = set(), set(), set()
        self.failed = None

    def pytest_runtest_logreport(self, report):
        node = report.nodeid
        self.ran.add(node)
        if report.failed and not self.failed:
            self.failed = node
        if report.skipped:
            self.skipped.add(node)
        if report.when == "call" and report.passed and not hasattr(report, "wasxfail"):
            self.passed.add(node)

counts = Count()
names = [name for _, _, files in os.walk("tests") for name in files
         if name.endswith(".py") and (name.startswith("test_") or name.endswith("_test.py"))]
mode = ["--import-mode=importlib"] if len(set(names)) < len(names) else []
code = pytest.main([*mode, "tests", "-q", "-p", "no:cacheprovider", "-o", "addopts=",
                    "-o", "python_files=test_*.py *_test.py"], plugins=[counts])
if code or counts.failed:
    if counts.failed:
        print("CJK-FAIL pytest", counts.failed.split("[")[0].replace("/", ".").replace("::", "."), file=receipt, flush=True)
    sys.exit(1)
print("CJK-OK", len(counts.ran), len(counts.passed - counts.skipped), 0, len(counts.skipped), file=receipt, flush=True)
'`

async function selectRunners(
  root: string,
  files: Manifest,
  pytest: boolean,
  signal: AbortSignal
): Promise<Runner[]> {
  let unit = false
  let usePytest = false
  let hooks = false
  for (const path of files.keys()) {
    if (!suiteFile.test(path) && !testPackage.test(path)) {
      continue
    }
    signal.throwIfAborted()
    const { buffer } = await readSnapshotFile(root, files, path)
    const source = buffer.toString('utf8')
    const standard = /\/test_[^/]+\.py$/.test(path)
    if (standard || testPackage.test(path)) {
      hooks ||= /^def\s+load_tests\s*\(/m.test(source)
    }
    if (standard && usesUnittest(source)) {
      unit = true
    }
    if (!pytest && (unit || hooks)) {
      return ['unittest']
    }
    if (
      pytest &&
      suiteFile.test(path) &&
      (pytestTest.test(source) || (!standard && usesUnittest(source)))
    ) {
      usePytest = true
    }
    // pytest collects TestCase classes but ignores the unittest load_tests protocol.
    if (usePytest && hooks) {
      return ['load_tests', 'pytest']
    }
  }
  if (usePytest) {
    return ['pytest']
  }
  return unit || hooks ? ['unittest'] : []
}

const commands = { unittest: runTests, pytest: runPytest, load_tests: `${runTests} hooks` }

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
  runner: Runner,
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
    const result = await runIsolated(clean.root, commands[runner], signal)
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
    warning: '请检查 tests 下的测试用例、依赖和实现，修复后重新验证。'
  })
  try {
    const pytest = files.has(pytestPath)
    const original = await selectRunners(
      project.origin,
      project.files,
      pytest || project.files.has(pytestPath),
      deadline
    )
    const modified = changes(project.files, files).some((path) => path.startsWith('tests/'))
    const current = modified ? await selectRunners(project.root, files, pytest, deadline) : original
    if (!original.length && !current.length) {
      return
    }
    if (original.includes('pytest') && !pytest) {
      return reject('缺少原项目的 pytest 依赖，请在 .deps 中离线安装。')
    }
    if (
      original.length &&
      [...project.files.keys()].some(
        (path) => (suiteFile.test(path) || testPackage.test(path)) && !files.has(path)
      )
    ) {
      return reject('原有测试文件被删除，请恢复。')
    }
    const reports: string[] = []
    for (const baseline of original.length && modified ? [true, false] : [false]) {
      const runners = baseline ? original : current
      if (!runners.length) {
        return reject('交付副本未发现可运行的测试。')
      }
      const label = baseline ? '原始测试' : '交付测试'
      for (const runner of runners) {
        const result = await checkSuite(project, files, baseline, runner, deadline)
        if (result.error) {
          return reject(`${label}失败。\n${result.error}`)
        }
        reports.push(`${runner} ${label}${result.summary}`)
      }
    }
    return { acceptance: `独立验收通过：${reports.join('；')}。` }
  } catch {
    signal.throwIfAborted()
    return reject(deadline.aborted ? '超过 30 秒。' : '无法核对测试快照或运行沙箱。')
  }
}
