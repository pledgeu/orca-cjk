import { isPlainRecord } from '#shared/validation/plain-record'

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
    'Run /bin/sh in project root. Use sed for ranges. For bundled wheels: python3 -m pip install --no-index --no-deps --target .deps vendor/*.whl. PYTHONPATH includes .deps. No persistent shell state.',
    { command: 'Shell command. Use && between dependent operations.' }
  ),
  definition(
    'read_file',
    'Read UTF-8, clipped at 24k chars. Batch related files. Repeated results may refer to earlier calls.',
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
    'update_plan',
    'Record or revise a short task-specific plan. Use alongside other tools, including when changing strategy. This never verifies code.',
    {
      completed: 'Completed work and decisions to retain.',
      current: 'One concrete next action.',
      next: 'Remaining constraints and unchecked edge cases.'
    }
  ),
  definition(
    'verify',
    'Test in a clean copy with .deps. Use python3 -m unittest, pytest or a .py/.sh check. Only && on one line. No semicolons, exit-code echoes or multi-line shell. Returns changed paths.',
    { command: 'Test command with a meaningful exit status.' }
  )
]

export function validToolArguments(name: string, value: unknown): boolean {
  const schema = toolDefinitions.find((tool) => tool.function.name === name)?.function.parameters
  if (!schema || !isPlainRecord(value) || Object.keys(value).length !== schema.required.length) {
    return false
  }
  return schema.required.every((key) => {
    const entry = value[key]
    if (typeof entry !== 'string' || !entry.isWellFormed() || entry.includes('\0')) {
      return false
    }
    if (name === 'update_plan') {
      return entry.length <= 500 && (key !== 'current' || entry.trim().length > 0)
    }
    if (key === 'path' || key === 'command') {
      return entry.trim().length > 0
    }
    return key !== 'find' || entry.length > 0
  })
}
