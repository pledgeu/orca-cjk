import { isPlainRecord } from '#shared/validation/plain-record'
import { repositorySensitive } from './secrets'
import { runIsolated } from './isolation'

function definition(name: string, description: string, args: Record<string, string>) {
  const properties = Object.fromEntries(
    Object.entries(args).map(([key, detail]) => [key, { type: 'string', description: detail }])
  )
  return {
    type: 'function',
    function: {
      name,
      description,
      parameters: {
        type: 'object',
        properties,
        required: Object.keys(args),
        additionalProperties: false
      }
    }
  }
}

const path = 'Relative file name under the project root.'
export const toolDefinitions = [
  definition(
    'shell',
    'Run a noninteractive /bin/sh command from the project root. Supports Python 3.12, git, shell and offline pip. Use python3 -m pip install --no-index --no-deps --target .deps vendor/*.whl. PYTHONPATH includes .deps. No network; each command has a 30-second limit and output is clipped. Writes are limited to the project directory and $TMPDIR (.cjk-runtime); /tmp is not writable. State persists on disk, not between shells.',
    { command: 'Shell command. Use && between dependent operations.' }
  ),
  definition(
    'read_file',
    'Read up to 64 KiB of a UTF-8 project file. For larger files use shell and sed.',
    { path }
  ),
  definition(
    'write_file',
    'Create or replace one UTF-8 project file, including missing parent directories. Prefer edit_file for small changes.',
    { path, content: 'Complete text of the new version.' }
  ),
  definition('edit_file', 'Replace exactly one matching section of a UTF-8 project file.', {
    path,
    find: 'Unique literal text to replace.',
    replace: 'New text.'
  }),
  definition(
    'verify',
    "Run the project's real tests or checks in a clean copy after the last edit. Nonzero exit means failure. Use && to include multiple checks. On success the verified copy is saved; do not modify files afterwards—reply with a summary.",
    { command: 'Test command with a meaningful exit status.' }
  )
]

const fileOperation = String.raw`import base64, json, pathlib, sys
action, args = json.loads(base64.b64decode(sys.argv[1]))
p = pathlib.Path(args['path'])
if p.is_absolute() or '..' in p.parts or not p.parts or any(q.lower() in ('.git','.cjk-runtime') for q in p.parts):
    sys.exit('Use a relative project path')
if any(q.is_symlink() for q in (p,*p.parents)):
    sys.exit('Symbolic links are not allowed')
if action=='read_file':
    with p.open(encoding='utf-8') as f:
        s=f.read(65537)
    print(s[:65536],end='\n[use sed to read more]' if len(s)>65536 else '')
else:
    if action=='edit_file':
        if p.stat().st_size>4194304: sys.exit('File too large for edit_file')
        s=p.read_bytes().decode()
        a=args['find']
        if not a or s.find(a)<0 or s.find(a)!=s.rfind(a): sys.exit('Expected a single exact match. Reread the file.')
        s=s.replace(a,args['replace'],1)
    else:
        s=args['content']
    p.parent.mkdir(parents=True,exist_ok=True)
    p.write_bytes(s.encode())
    print(str(p), 'written', len(s.encode()), 'bytes')`

function commandFor(name: string, args: unknown) {
  const schema = toolDefinitions.find((t) => t.function.name === name)?.function.parameters
  if (
    !schema ||
    !isPlainRecord(args) ||
    Object.keys(args).length !== schema.required.length ||
    schema.required.some((k) => typeof args[k] !== 'string')
  ) {
    throw new Error('Invalid tool parameters')
  }
  if (name === 'shell' || name === 'verify') {
    if (typeof args.command !== 'string' || !args.command.trim()) {
      throw new Error('Expected a command')
    }
    return name === 'verify' ? `set -e -o pipefail\n${args.command}` : args.command
  }
  const data = Buffer.from(JSON.stringify([name, args])).toString('base64')
  return `python3 -I -S -c '${fileOperation.replaceAll("'", "'\\''")}' '${data}'`
}

export function safeOutput(text: string, root: string) {
  const clean = text.replaceAll(root, '.').replaceAll(/\/Users\/[^/\s]+/g, '~')
  return repositorySensitive(clean) ? '[Output withheld: possible credentials]' : clean
}

export async function executeTool(
  root: string,
  name: string,
  args: unknown,
  signal: AbortSignal
): Promise<string> {
  signal.throwIfAborted()
  try {
    const command = commandFor(name, args)
    if (Buffer.byteLength(command) > 192 * 1024 || command.includes('\0')) {
      throw new Error('Invalid command')
    }
    const result = await runIsolated(root, command, signal)
    let binary = false
    const clip = (value: string) => {
      if (value.includes('\0') || /(?:\uFFFD[^\n]{0,16}){4}/u.test(value)) {
        binary = true
        return '[Binary output omitted. Inspect text files or use Python to summarize metadata.]'
      }
      const text = safeOutput(value, root)
      return text.length > 24000
        ? `${text.slice(0, 14000)}\n[… clipped …]\n${text.slice(-9600)}`
        : text
    }
    return JSON.stringify({
      ...result,
      stdout: clip(result.stdout),
      stderr: clip(result.stderr),
      truncated:
        binary || result.truncated || result.stdout.length > 24000 || result.stderr.length > 24000
    })
  } catch {
    signal.throwIfAborted()
    return JSON.stringify({
      exitCode: 1,
      stderr:
        'Tool unavailable or invalid arguments. Check the tool name, parameters, command size and local sandbox.'
    })
  }
}
