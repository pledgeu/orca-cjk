import { isPlainRecord } from '#shared/validation/plain-record'
import { repositorySensitive } from './secrets'
import { validToolArguments } from './definitions'
import { runIsolated } from './isolation'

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
        start=s.find(a)
        if start<0 or start!=s.rfind(a):
            key=next((line.strip() for line in a.splitlines() if line.strip()),'')[:100]
            near=[str(i) for i,line in enumerate(s.splitlines(),1) if key and key in line][:6]
            sys.exit('Expected a single exact match. Found %s. Candidate line numbers: %s. Reread the current file.'%('none' if start<0 else 'multiple',', '.join(near) or 'none'))
        s=s.replace(a,args['replace'],1)
    else:
        s=args['content']
    p.parent.mkdir(parents=True,exist_ok=True)
    p.write_bytes(s.encode())
    print(str(p), 'written', len(s.encode()), 'bytes')`

function commandFor(name: string, args: unknown) {
  if (!isPlainRecord(args) || !validToolArguments(name, args)) {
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
