import { lstat, mkdir, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { RepositoryProject } from './actions'
import { runIsolated } from './isolation'
import { changes, prepareRepository, readSnapshotFile, snapshot } from './snapshot'

// Count methods defined by new modules, not imported cases, failed fixtures or individual subtests.
const replay = `python3 -I -B -S -c '
import base64, json, os, sys, unittest
out = os.fdopen(os.dup(1), "w")
os.dup2(2, 1)
sys.path.extend(map(os.path.abspath, (".", "src", ".deps", "tests")))
prefix = "tests." if os.path.isfile("tests/__init__.py") else ""
paths = json.loads(base64.b64decode(sys.argv[1]))
wanted = {prefix + os.path.basename(p)[:-3]: os.path.abspath(p) for p in paths}

class Evidence(unittest.TestResult):
    def __init__(self):
        super().__init__()
        self.hits, self.invalid = set(), set()

    def addFailure(self, test, err):
        cls = type(test)
        name = getattr(test, "_testMethodName", "")
        method = cls.__dict__.get(name)
        module = sys.modules.get(cls.__module__)
        if cls.__module__ not in wanted or getattr(module, "__file__", None) != wanted[cls.__module__]:
            return
        frame = err[2]
        while frame and frame.tb_frame.f_code is not getattr(method, "__code__", None):
            frame = frame.tb_next
        if frame and issubclass(err[0], AssertionError):
            self.hits.add((cls, name))
        else:
            self.addError(test, err)

    def addError(self, test, err):
        self.invalid.add((type(test), getattr(test, "_testMethodName", "")))

    def addSkip(self, test, reason):
        self.addError(getattr(test, "test_case", test), None)

    def addSubTest(self, test, subtest, err):
        if err:
            self.addFailure(test, err)

r = Evidence()
unittest.TestLoader().loadTestsFromNames(sorted(wanted)).run(r)
print("CJK-REPLAY", len(r.hits - r.invalid), file=out, flush=True)
'`

const regression = /^tests\/test_[\p{L}\p{N}_]+\.py$/u
const maxBytes = 16 * 1024 * 1024

export async function replayRegressions(
  project: RepositoryProject,
  signal: AbortSignal,
  onAttempt: () => void
): Promise<string | undefined> {
  if (project.files.size > 600) {
    return
  }
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(6500)])
  try {
    deadline.throwIfAborted()
    const folder = join(project.root, 'tests')
    if ((await realpath(folder)) !== folder) {
      return
    }
    const tests = (await readdir(folder, { withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => `tests/${entry.name}`)
      .filter((p) => regression.test(p) && !project.files.has(p))
    if (!tests.length || tests.length > 32) {
      return
    }
    onAttempt()
    let bytes = 0
    for (const name of project.files.keys()) {
      deadline.throwIfAborted()
      bytes += (await lstat(join(project.origin, name))).size
      if (bytes > maxBytes) {
        return
      }
    }
    const { files } = await snapshot(project.root, deadline)
    if (files.size > 600) {
      return
    }
    const copy = await prepareRepository(project.origin, deadline)
    try {
      if (
        project.identity.dev !== copy.identity.dev ||
        project.identity.ino !== copy.identity.ino ||
        changes(project.files, copy.files).length
      ) {
        return
      }
      await rm(join(copy.root, '.deps'), { recursive: true, force: true })
      const deps = [...files.keys()].filter((p) => p.startsWith('.deps/'))
      for (const name of [...tests, ...deps]) {
        deadline.throwIfAborted()
        const { buffer, mode } = await readSnapshotFile(project.root, files, name)
        bytes += buffer.length
        if (bytes > maxBytes) {
          return
        }
        const target = join(copy.root, name)
        await mkdir(dirname(target), { recursive: true, mode: 0o700 })
        if ((await realpath(dirname(target))) !== dirname(target)) {
          return
        }
        await writeFile(target, buffer, { flag: 'wx', mode })
      }
      const encoded = Buffer.from(JSON.stringify(tests)).toString('base64')
      const result = await runIsolated(copy.root, `${replay} ${encoded}`, deadline)
      const count = /^CJK-REPLAY ([1-9]\d*)$/.exec(result.stdout.trim())?.[1]
      if (count && result.exitCode === 0 && !result.timedOut) {
        return `独立回放使用原始实现和当前 .deps 运行新增测试，${count} 个不同方法在旧版出现断言失败。不必重复重建旧版，仍须 verify 验收当前改动。`
      }
    } finally {
      await rm(copy.root, { recursive: true, force: true, maxRetries: 2 })
    }
  } catch {
    signal.throwIfAborted()
  }
  return undefined
}
