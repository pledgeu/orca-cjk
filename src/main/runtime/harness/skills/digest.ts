import { createHash } from 'node:crypto'
import { normalizeSkill } from '#shared/orca-cjk-skills'
import { extractFrontMatter } from '#shared/markdown/markdown-front-matter'

export function validSkillLength(text: string): boolean {
  if (text.length > 32_001 + 8192) {
    return false
  }
  const body = extractFrontMatter(text)?.body ?? text
  return body.length <= 32_000 || (body.length === 32_001 && body.endsWith('\n'))
}

export function digestSkill(text: string): string {
  return createHash('sha256').update(normalizeSkill(text), 'utf8').digest('hex')
}
