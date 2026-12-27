import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, realpath, rmdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { parseDocument } from 'yaml'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { hasErrorCode, isFileMissing } from '#shared/errors/errno-code'
import { readNodeFileHandleWithinLimit } from '#shared/file-content/node-bounded-file-reader'
import { extractFrontMatter } from '#shared/markdown/markdown-front-matter'
import type { CjkSkill } from '#shared/orca-cjk'
import { normalizeSkill } from '#shared/orca-cjk-skills'
import {
  declaredSkillMetadata,
  summarizeSkillMarkdown
} from '#shared/skills/discovery/skill-metadata'
import { removeFileAtomicallyIfUnchanged } from '../../../filesystem/atomic-file-publication'
import { syncDirectory } from '../../../filesystem/durable-file-write'
import { digestSkill, validSkillLength } from './digest'

export { digestSkill } from './digest'

const FILE = 'SKILL.md'
const PASTE_MARKER = 'orca-cjk-source: paste'

function safeName(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > 100 ||
    value.trim() !== value ||
    Buffer.byteLength(value) > 255 ||
    value.startsWith('.') ||
    value.endsWith('.') ||
    /[<>:"/\\|?*\p{Cc}]/u.test(value) ||
    /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(value)
  ) {
    throw new Error('请使用有效的 Skill 名称，不要包含路径。')
  }
  return value
}

function checkedContent(payload: string): string {
  if (typeof payload !== 'string' || payload.length > 256 * 1024 || payload.includes('\0')) {
    throw new Error('请使用有效的 UTF-8 Markdown 文本。')
  }
  const text = normalizeSkill(payload)
  if (!validSkillLength(text) || !(extractFrontMatter(text)?.body ?? text).trim()) {
    throw new Error('Skill 正文应为 1 至 32,000 个字符，请精简过长的文件头。')
  }
  return text
}

function withName(text: string, name: string, pasted: boolean): string {
  const front = extractFrontMatter(text)
  if (front && front.raw.startsWith('---')) {
    const header = front.raw.split('\n').slice(1, -2).join('\n')
    const document = parseDocument(header, { logLevel: 'silent' })
    if (document.errors.length) {
      throw new Error('请检查 Skill 的 YAML 文件头。')
    }
    if (
      !document.has('description') ||
      (pasted && document.get('description') === document.get('name'))
    ) {
      document.set('description', name)
    }
    document.set('name', name)
    if (pasted) {
      document.set('orca-cjk-source', 'paste')
    }
    return checkedContent(`---\n${String(document)}---\n${front.body}`)
  }
  const quoted = JSON.stringify(name)
  const marker = pasted ? `${PASTE_MARKER}\n` : ''
  return checkedContent(`---\nname: ${quoted}\ndescription: ${quoted}\n${marker}---\n${text}`)
}

async function directory(parent: string, name: string, create = false): Promise<string> {
  const path = join(parent, name)
  if (create) {
    try {
      await mkdir(path, { mode: 0o700 })
    } catch (error) {
      if (!hasErrorCode(error, 'EEXIST')) {
        throw error
      }
    }
  }
  if (!(await lstat(path)).isDirectory()) {
    throw new Error('Skill 目录不能是符号链接。')
  }
  const resolved = await realpath(path)
  if (dirname(resolved) !== parent) {
    throw new Error('Skill 目录超出允许的范围。')
  }
  return resolved
}

async function root(base: string, project: boolean, create = false): Promise<string> {
  const parent = await directory(await realpath(base), project ? '.agents' : '.orca-cjk', create)
  return directory(parent, 'skills', create)
}

async function readSkill(folder: string, id: string, project: boolean) {
  const dir = await directory(folder, safeName(id))
  const file = join(dir, FILE)
  const before = await lstat(file)
  if (!before.isFile() || before.nlink !== 1 || dirname(await realpath(file)) !== dir) {
    throw new Error('请使用独立的 SKILL.md 文件。')
  }
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  const handle = await open(file, flags)
  try {
    const { buffer, stats } = await readNodeFileHandleWithinLimit(handle, 256 * 1024, {
      regularFileOnly: true
    })
    if (
      before.ino !== stats.ino ||
      before.dev !== stats.dev ||
      stats.nlink !== 1 ||
      dirname(await realpath(file)) !== dir
    ) {
      throw new Error('Skill 文件已变更，请重新打开。')
    }
    const text = checkedContent(new TextDecoder('utf-8', { fatal: true }).decode(buffer))
    const metadata = declaredSkillMetadata(text)
    const pasted = extractFrontMatter(text)?.raw.split('\n').includes(PASTE_MARKER)
    const skill: CjkSkill = {
      id,
      name: metadata?.name && metadata.name.length <= 100 ? metadata.name : id,
      description: metadata?.description,
      content: text,
      digest: digestSkill(text),
      updatedAt: stats.mtimeMs,
      source: project ? 'project' : pasted ? 'paste' : 'personal'
    }
    return { skill, dir, file, original: buffer.toString('utf8') }
  } finally {
    await handle.close()
  }
}

async function discover(base: string, project: boolean): Promise<CjkSkill[]> {
  try {
    const folder = await root(base, project)
    const entries = await readdir(folder, { withFileTypes: true })
    const directories = entries.filter((entry) => entry.isDirectory())
    const found = await mapWithConcurrency(directories, 4, async (entry) => {
      try {
        return (await readSkill(folder, entry.name, project)).skill
      } catch {
        return null
      }
    })
    return found.filter((skill) => skill !== null)
  } catch (error) {
    if (isFileMissing(error) || project) {
      return []
    }
    throw new Error('无法读取个人 Skill 目录。')
  }
}

async function writeNew(folder: string, name: string, text: string): Promise<CjkSkill> {
  const path = join(folder, safeName(name))
  await mkdir(path, { mode: 0o700 })
  const dir = await directory(folder, name)
  await writeFile(join(dir, FILE), text, { flag: 'wx', mode: 0o600, flush: true })
  await syncDirectory(dir)
  await syncDirectory(folder)
  return (await readSkill(folder, name, false)).skill
}

export class SkillLibrary {
  constructor(
    private readonly projectRoot?: string,
    private readonly homeDirectory = homedir()
  ) {}

  async listSkills(saved: CjkSkill[] = []): Promise<CjkSkill[]> {
    const personal = await discover(this.homeDirectory, false)
    const project = this.projectRoot ? await discover(this.projectRoot, true) : []
    const all = new Map(personal.map((skill) => [skill.id, skill]))
    for (const skill of project) {
      if (!all.has(skill.id)) {
        all.set(skill.id, skill)
      }
    }
    return [...all.values()].map((skill) => {
      const previous = saved.find((old) => old.id === skill.id && old.source === skill.source)
      if (previous && (previous.digest ?? digestSkill(previous.content)) !== skill.digest) {
        return { ...skill, changed: true }
      }
      return skill
    })
  }

  async importSkill(source: 'file' | 'paste', payload: string, name?: string): Promise<CjkSkill> {
    if (source !== 'file' && source !== 'paste') {
      throw new Error('请导入文件或粘贴 Skill 文本。')
    }
    const text = checkedContent(payload)
    const id = safeName(
      (source === 'paste' ? name : undefined) ?? summarizeSkillMarkdown(text).name ?? name
    )
    const content = source === 'paste' ? withName(text, id, true) : text
    try {
      return await writeNew(await root(this.homeDirectory, false, true), id, content)
    } catch {
      throw new Error('无法导入 Skill，请检查同名目录和写入权限。')
    }
  }

  async deleteSkill(id: string, expectedDigest?: string): Promise<void> {
    safeName(id)
    try {
      const { skill, dir, file, original } = await readSkill(
        await root(this.homeDirectory, false),
        id,
        false
      )
      if (
        (expectedDigest !== undefined && expectedDigest !== skill.digest) ||
        !removeFileAtomicallyIfUnchanged(file, original)
      ) {
        throw new Error('Skill 已变更。')
      }
      // Never remove neighboring assets, even when the Skill directory is user-managed.
      await rmdir(dir).catch(() => {})
    } catch {
      throw new Error('无法删除 Skill，请确认个人 Skill 未变更。')
    }
  }

  async renameSkill(id: string, name: string, expectedDigest?: string): Promise<CjkSkill> {
    safeName(id)
    safeName(name)
    try {
      const folder = await root(this.homeDirectory, false)
      const { skill, dir } = await readSkill(folder, id, false)
      if (
        (expectedDigest !== undefined && expectedDigest !== skill.digest) ||
        (await readdir(dir)).length !== 1
      ) {
        throw new Error('Skill 已变更或有附属文件。')
      }
      if (name === id) {
        return skill
      }
      const renamed = await writeNew(
        folder,
        name,
        withName(skill.content, name, skill.source === 'paste')
      )
      await this.deleteSkill(id, skill.digest)
      return renamed
    } catch {
      throw new Error('无法重命名 Skill，请检查同名目录、附属文件或外部更改。')
    }
  }
}
