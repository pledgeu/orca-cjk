import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { SkillLibrary } from './library'

let home: string
let personal: string
let project: string
let library: SkillLibrary

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'orca-cjk-skills-'))
  personal = join(home, '.orca-cjk', 'skills')
  project = join(home, 'workspace')
  library = new SkillLibrary(project, home)
})

afterEach(async () => {
  await rm(home, { recursive: true, force: true })
})

it('hashes the complete UTF-8 Markdown consistently and refuses stale changes without losing either version', async () => {
  const original = '\uFEFF---\r\nname: 规划\r\ndescription: 说明\r\n---\r\n你好\r\n\r\n'
  const saved = await library.importSkill('file', original)
  expect(saved).toMatchObject({
    id: '规划',
    description: '说明',
    source: 'personal',
    digest: '309d63919697987d6ed2731dce14aeb057535bac64244bd3d73ae7917fb83f8e',
    content: '---\nname: 规划\ndescription: 说明\n---\n你好\n'
  })
  await expect(library.importSkill('paste', 'overwrite', saved.id)).rejects.toThrow('无法导入')
  const path = join(personal, saved.id, 'SKILL.md')
  expect(await readFile(path, 'utf8')).toBe(saved.content)
  await writeFile(path, 'new version')
  const [modified] = await library.listSkills([saved])
  expect(modified).toMatchObject({ id: saved.id, changed: true, content: 'new version\n' })
  await expect(library.deleteSkill(saved.id, saved.digest)).rejects.toThrow('无法删除')
  await expect(library.renameSkill(saved.id, 'new', saved.digest)).rejects.toThrow('无法重命名')
  expect(await readFile(path, 'utf8')).toBe('new version')
})

it('retains the pasted source on rename and deletes only personal SKILL.md, preserving neighboring files and project skills', async () => {
  const folder = join(project, '.agents', 'skills', 'project')
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'SKILL.md'), 'project body')
  const pasted = await library.importSkill('paste', 'body', 'old')
  const renamed = await library.renameSkill('old', '新名字', pasted.digest)
  expect(renamed).toMatchObject({ name: '新名字', id: '新名字', source: 'paste' })
  expect(renamed.description).toBe('新名字')
  expect(renamed.content.endsWith('---\nbody\n')).toBe(true)
  const asset = join(personal, renamed.id, 'notes.txt')
  await writeFile(asset, 'neighbor')
  await library.deleteSkill(renamed.id, renamed.digest)
  await expect(library.deleteSkill('project')).rejects.toThrow('无法删除')
  expect(await readFile(asset, 'utf8')).toBe('neighbor')
  expect(await library.listSkills()).toEqual([
    expect.objectContaining({
      id: 'project',
      source: 'project',
      content: 'project body\n'
    })
  ])
})

it('blocks path traversal and symbolic-link escapes in both library roots', async () => {
  const target = join(home, 'outside')
  await mkdir(target)
  await writeFile(join(target, 'SKILL.md'), 'private')
  await mkdir(personal, { recursive: true })
  await mkdir(join(project, '.agents', 'skills'), { recursive: true })
  const link = process.platform === 'win32' ? 'junction' : 'dir'
  await symlink(target, join(personal, 'linked'), link)
  await symlink(target, join(project, '.agents', 'skills', 'linked'), link)
  expect(await library.listSkills()).toEqual([])
  await expect(library.importSkill('paste', 'test', '../outside')).rejects.toThrow('路径')
  await expect(library.deleteSkill('..\\outside')).rejects.toThrow('路径')
  await expect(library.deleteSkill('linked')).rejects.toThrow('无法删除')
  expect(await readFile(join(target, 'SKILL.md'), 'utf8')).toBe('private')
})
