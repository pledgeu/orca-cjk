import { join } from 'node:path'
import type { Nodes } from 'mdast'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { DocumentError } from './document-validation'
import { openDocuments, type WorkspaceDocuments } from './documents'

const TASK = 'TASK.md'
const markdown = unified().use(remarkParse)

function taskLinks(content: string): string[] {
  if (!content.trim()) {
    throw new DocumentError('请先在 TASK.md 中填写任务。')
  }
  const names = new Set<string>()
  const pending: Nodes[] = [markdown.parse(content)]
  while (pending.length) {
    const node = pending.pop()
    if (node && 'children' in node) {
      for (let i = node.children.length - 1; i >= 0; i--) {
        pending.push(node.children[i])
      }
    }
    if (node?.type === 'linkReference') {
      throw new DocumentError('请在 TASK.md 中使用行内链接，例如 [规则](rules.md)。')
    }
    if (node?.type !== 'link') {
      continue
    }
    let name: string
    try {
      name = decodeURIComponent(node.url.replace(/^\.\//, ''))
    } catch {
      throw new DocumentError('请检查 TASK.md 中的链接编码。')
    }
    if (/[#:/\\?]/.test(name)) {
      throw new DocumentError('TASK.md 只能链接同级文件，例如 [规则](rules.md)。')
    }
    if (name !== TASK) {
      names.add(name)
    }
  }
  return [...names]
}

export function openTaskDocuments(folder: string): Promise<WorkspaceDocuments> {
  return openDocuments([join(folder, TASK)], taskLinks)
}
