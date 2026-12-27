import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { lstat, realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import { createOutputSink } from '@orca/process-host/bounded-output-sink'
import { forceTerminateProcessTree } from '@orca/process-host/process-tree-termination'

const GIT_BIN = '/Library/Developer/CommandLineTools/usr/bin'
const OUTPUT_BYTES = 64 * 1024
const PROFILE = `
(version 1)
(deny default)
(allow process-fork)
(deny syscall-unix (syscall-number SYS_setsid SYS_setpgid SYS_posix_spawn))
(allow file-read* file-write* (subpath (param "PROJECT")))
(allow file-read-metadata
  (path-ancestors (param "PROJECT"))
  (path-ancestors (param "PYTHON"))
  (path-ancestors "${GIT_BIN}/git")
  (literal "/opt/homebrew/opt/openssl@3") (literal "/opt/homebrew/opt/mpdecimal")
  (literal "/opt/homebrew/opt/sqlite") (literal "/opt/homebrew/opt/xz"))
(allow file-read* file-write-data (literal "/dev/null"))
(allow file-read*
  (literal "/") (literal "/private/var/select/sh")
  (literal "/dev/urandom") (literal "/dev/random")
  (literal "/System/Library/CoreServices/SystemVersion.plist")
  (literal "/opt/homebrew/lib/python3.12/site-packages")
  (subpath "/opt/homebrew/lib/python3.12/site-packages/pip")
  (regex #"^/opt/homebrew/Cellar/python@3[.]12/[^/]+/lib/python3[.]12/site-packages/pip(/|$)"))
(allow sysctl-read
  (sysctl-name "kern.ostype") (sysctl-name "kern.osrelease") (sysctl-name "kern.version")
  (sysctl-name "kern.hostname") (sysctl-name "hw.machine"))
(allow file-read* file-map-executable
  (regex #"^/opt/homebrew/Cellar/(openssl@3|sqlite|mpdecimal|xz)/[^/]+/lib/lib[^/]+[.]dylib$")
  (regex #"^/opt/homebrew/Cellar/python@3[.]12/[^/]+/Frameworks/Python[.]framework/Versions/3[.]12(/|$)"))
(allow process-exec file-read* file-map-executable
  (literal (param "PYTHON")) (literal "${GIT_BIN}/git")
  (literal "/bin/sh") (literal "/bin/bash") (literal "/bin/cat") (literal "/bin/chmod")
  (literal "/bin/cp") (literal "/bin/date") (literal "/bin/echo") (literal "/bin/ln")
  (literal "/bin/ls") (literal "/bin/mkdir") (literal "/bin/mv") (literal "/bin/pwd")
  (literal "/bin/rm") (literal "/bin/rmdir") (literal "/bin/sleep") (literal "/bin/test")
  (literal "/usr/bin/awk") (literal "/usr/bin/basename") (literal "/usr/bin/cut")
  (literal "/usr/bin/diff") (literal "/usr/bin/dirname") (literal "/usr/bin/env")
  (literal "/usr/bin/find") (literal "/usr/bin/grep") (literal "/usr/bin/head")
  (literal "/usr/bin/mktemp") (literal "/usr/bin/patch") (literal "/usr/bin/printf")
  (literal "/usr/bin/sed") (literal "/usr/bin/sort") (literal "/usr/bin/stat")
  (literal "/usr/bin/tail") (literal "/usr/bin/tee") (literal "/usr/bin/touch")
  (literal "/usr/bin/tr") (literal "/usr/bin/uniq") (literal "/usr/bin/wc")
  (literal "/usr/bin/which") (literal "/usr/bin/xargs"))
`

// Homebrew's launcher uses posix_spawn, which could move descendants out of our process group.
const BOOTSTRAP = `
set -e
umask 077
ulimit -f 65536
ulimit -n 256
test -d "$HOME" && test ! -L "$HOME" && test ! -L "$HOME/bin" || exit 125
/bin/mkdir -p "$HOME/bin"
for name in python python3 python3.12; do
  /bin/rm -f "$HOME/bin/$name"
  /bin/ln -s "$1" "$HOME/bin/$name"
done
exec /bin/sh -c 'pip() { python3 -m pip "$@"; }
pip3() { python3 -m pip "$@"; }
'"$2"
`

function environment(root: string, home: string): NodeJS.ProcessEnv {
  return {
    ORCA_BACKGROUND_LAUNCH: '1',
    PATH: `${join(home, 'bin')}:${GIT_BIN}:/bin:/usr/bin`,
    HOME: home,
    TMPDIR: home,
    TMP: home,
    TEMP: home,
    LANG: 'en_US.UTF-8',
    TZ: 'UTC',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_ATTR_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_PAGER: 'cat',
    PIP_CONFIG_FILE: '/dev/null',
    PIP_CACHE_DIR: home,
    PIP_DISABLE_PIP_VERSION_CHECK: '1',
    PIP_NO_INDEX: '1',
    PIP_NO_INPUT: '1',
    PIP_NO_CACHE_DIR: '1',
    PYTHONEXECUTABLE: join(home, 'bin', 'python3'),
    PYTHONNOUSERSITE: '1',
    PYTHONDONTWRITEBYTECODE: '1',
    PYTHONPATH: join(root, '.deps')
  }
}

type IsolatedResult = {
  stdout: string
  stderr: string
  exitCode: number
  truncated: boolean
  timedOut: boolean
}

const commands = new Map<string, Promise<void>>()

export function runIsolated(
  root: string,
  command: string,
  signal: AbortSignal,
  options: { timeoutMs?: number } = {}
) {
  return runKeyedSerializedOperation(commands, root, () => launch(root, command, signal, options))
}

async function launch(
  root: string,
  command: string,
  signal: AbortSignal,
  options: { timeoutMs?: number } = {}
): Promise<IsolatedResult> {
  signal.throwIfAborted()
  if (process.platform !== 'darwin') {
    throw new Error('此执行环境需要 macOS 沙箱。')
  }
  const home = join(root, '.cjk-runtime')
  if (
    root === '/' ||
    root.includes(':') ||
    (await realpath(root)) !== root ||
    !(await lstat(home)).isDirectory()
  ) {
    throw new Error('隔离项目目录无效。')
  }
  const launcher = await realpath('/opt/homebrew/bin/python3.12')
  const python = await realpath(
    join(dirname(launcher), '../Resources/Python.app/Contents/MacOS/Python')
  )
  if (!python.startsWith('/opt/homebrew/Cellar/python@3.12/')) {
    throw new Error('未找到可用的 Homebrew Python 3.12。')
  }
  signal.throwIfAborted()
  const child = spawnProcess({
    program: '/usr/bin/sandbox-exec',
    args: [
      '-D',
      `PROJECT=${root}`,
      '-D',
      `PYTHON=${python}`,
      '-p',
      PROFILE,
      '/bin/sh',
      '-c',
      BOOTSTRAP,
      'sh',
      python,
      command
    ],
    detached: true,
    stdio: 'pipe',
    env: environment(root, home),
    cwd: root
  })
  const stdout = createOutputSink(OUTPUT_BYTES, 'head')
  const stderr = createOutputSink(OUTPUT_BYTES, 'head')
  let timedOut = false
  let termination: Promise<boolean> | undefined
  const stop = (): void => {
    clearTimeout(timer)
    termination ??= forceTerminateProcessTree(child)
  }
  const timer = setTimeout(
    () => {
      timedOut = true
      stop()
    },
    Math.min(options.timeoutMs ?? 30_000, 120_000)
  )
  signal.addEventListener('abort', stop, { once: true })
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject)
      child.once('exit', stop)
      child.once('close', resolve)
      for (const stream of [child.stdin, child.stdout, child.stderr]) {
        stream.on('error', () => {})
      }
      child.stdout.on('data', stdout.write)
      child.stderr.on('data', stderr.write)
      child.stdin.end()
      if (signal.aborted) {
        stop()
      }
    })
    if (!(await termination)) {
      throw new Error('无法确认隔离进程组已退出。')
    }
    signal.throwIfAborted()
    return {
      stdout: stdout.text(),
      stderr: stderr.text(),
      exitCode: timedOut ? 124 : (code ?? 1),
      truncated: stdout.truncated() || stderr.truncated(),
      timedOut
    }
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
  }
}
