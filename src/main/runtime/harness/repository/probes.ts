import { lstat, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { RepositoryProject } from './actions'
import { runIsolated } from './isolation'
import { changes, prepareRepository, readSnapshotFile } from './snapshot'
import { safeOutput } from './tools'

// Each probe flips one comparison in a disposable copy. Survival is a review hint, never a verdict.
const probe = `python3 -I -S -B -c '
import ast, base64, os, pathlib, sys, unittest
out = os.fdopen(os.dup(1), "w")
os.dup2(2, 1)
path = pathlib.Path(base64.b64decode(sys.argv[1]).decode())
code = path.read_bytes()
tree = ast.parse(code)
swap = {ast.Gt:ast.GtE, ast.GtE:ast.Gt, ast.Lt:ast.LtE, ast.LtE:ast.Lt, ast.Eq:ast.NotEq, ast.NotEq:ast.Eq}
cases = [n for n in ast.walk(tree) if isinstance(n, ast.Compare) and len(n.ops)==1 and type(n.ops[0]) in swap]
if not cases:
    sys.exit(2)
node = min(cases, key=lambda n: (isinstance(n.ops[0], (ast.Eq,ast.NotEq)), n.lineno))
lines = code.splitlines(True)
left, right = node.left, node.comparators[0]
if left.end_lineno != right.lineno:
    sys.exit(2)
i = left.end_lineno-1
old = lines[i][left.end_col_offset:right.col_offset].strip()
op = {b">":b">=", b">=":b">", b"<":b"<=", b"<=":b"<", b"==":b"!=", b"!=":b"=="}.get(old)
if not op:
    sys.exit(2)
lines[i] = lines[i][:left.end_col_offset]+b" "+op+b" "+lines[i][right.col_offset:]
path.write_bytes(b"".join(lines))
sys.path.extend(map(os.path.abspath, (".","src",".deps","tests")))
suite = unittest.TestLoader().discover("tests","test_*.py", top_level_dir="." if os.path.isfile("tests/__init__.py") else None)
r = unittest.TestResult()
suite.run(r)
if not r.testsRun or r.errors or r.unexpectedSuccesses or r.testsRun <= len(r.skipped):
    sys.exit(2)
print("caught" if r.failures else "review", i+1, old.decode(), op.decode(), file=out, flush=True)
'`

export async function probeBoundaries(
  project: RepositoryProject,
  files: RepositoryProject['files'],
  signal: AbortSignal
) {
  const paths = changes(project.files, files).filter(
    (path) => files.has(path) && !/^(?:tests?\/|\.deps\/)/.test(path) && path.endsWith('.py')
  )
  if (
    !paths.length ||
    files.size > 800 ||
    [...files.keys()].some((p) => /^tests\/.+\/test_[^/]+\.py$/.test(p)) ||
    ![...files.keys()].some((p) => /^tests\/test_[^/]+\.py$/.test(p))
  ) {
    return
  }
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(5500)])
  const survivors: string[] = []
  let tested = 0
  try {
    let bytes = 0
    for (const name of files.keys()) {
      deadline.throwIfAborted()
      bytes += (await lstat(join(project.root, name))).size
      if (bytes > 16 * 1024 * 1024) {
        return '项目较大，跳过可选边界抽查。'
      }
    }
    let attempts = 0
    for (const path of paths) {
      if (attempts >= 5) {
        break
      }
      const { buffer } = await readSnapshotFile(project.root, files, path)
      if (!/[<>]|==|!=/.test(buffer.toString('utf8'))) {
        continue
      }
      attempts++
      deadline.throwIfAborted()
      const copy = await prepareRepository(project.root, deadline, false)
      try {
        if (changes(files, copy.files).length) {
          break
        }
        const arg = Buffer.from(path).toString('base64')
        const result = await runIsolated(copy.root, `${probe} ${arg}`, deadline, {
          timeoutMs: 1800
        })
        const match = /^(review|caught) (\d+) ([<>!=]=?) ([<>!=]=?)$/.exec(result.stdout.trim())
        if (!match || result.exitCode !== 0 || result.timedOut) {
          continue
        }
        tested++
        if (match[1] === 'review') {
          survivors.push(safeOutput(`${path}:${match[2]} ${match[3]}→${match[4]}`, copy.root))
        }
      } finally {
        await rm(copy.root, { recursive: true, force: true, maxRetries: 2 })
      }
    }
  } catch {
    signal.throwIfAborted()
  }
  if (tested) {
    const note = survivors.length
      ? `以下变更未触发断言，可能等价。按需求判断是否补充有区分力的反例，补测后重新验证。\n${survivors.join('\n')}`
      : ''
    return `独立边界抽查（临时副本）触发断言 ${tested - survivors.length}/${tested}。${note}`
  }
  return undefined
}
