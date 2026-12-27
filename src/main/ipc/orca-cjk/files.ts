import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { dialog } from 'electron'
import { z } from 'zod'
import { isRepoOnCatalogHost } from '#shared/execution-host/execution-host'
import type { CjkEvalSummary } from '#shared/orca-cjk'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import type { Store } from '../../persistence/loading-store/store'
import { SkillLibrary } from '../../runtime/harness/skills/library'

export function library(store: Store) {
  const id = store.getWorkspaceSession('local').activeWorktreeId
  const workspace = id && splitWorktreeIdForFilesystem(id)
  if (!workspace || !isAbsolute(workspace.worktreePath)) {
    return new SkillLibrary()
  }
  const repo = store.getRepo(workspace.repoId)
  if (!repo || !isRepoOnCatalogHost(repo)) {
    return new SkillLibrary()
  }
  const meta = store.getWorktreeMeta(id)
  if (
    (!meta && repo.path !== workspace.worktreePath) ||
    (meta?.hostId && meta.hostId !== 'local')
  ) {
    return new SkillLibrary()
  }
  return new SkillLibrary(workspace.worktreePath)
}

const summary = lazyZodSchema(() =>
  z.object({
    createdAt: z.number(),
    incomplete: z.boolean().optional(),
    questions: z.number().int().nonnegative(),
    results: z
      .array(
        z.object({
          name: z.string().max(256),
          scored: z.number().int().nonnegative(),
          calls: z.number().int().nonnegative(),
          tokens: z.number().nullable(),
          passRate: z.number().nullable(),
          p95Ms: z.number(),
          costPerSuccess: z.number().nullable(),
          currency: z.string().max(8).optional(),
          repeated: z.boolean()
        })
      )
      .max(512)
  })
)

export async function latestEval(): Promise<CjkEvalSummary | null> {
  try {
    const report = JSON.parse(
      await readFile(join(homedir(), '.orca-cjk', 'eval', 'latest.json'), 'utf8')
    )
    return summary.parse(report)
  } catch {
    return null
  }
}

export async function saveExport(name: string, contents: string) {
  if (
    typeof name !== 'string' ||
    !/^orca-cjk-[\w-]{1,80}\.(?:json|csv|md)$/.test(name) ||
    typeof contents !== 'string'
  ) {
    throw new Error('请检查导出文件格式。')
  }
  if (/\bsk-[\w-]{16,}|\bbearer\s+[\w.+/=-]{12,}/i.test(contents)) {
    throw new Error('内容中存在疑似凭据，请移除后再导出。')
  }
  const { canceled, filePath } = await dialog.showSaveDialog({ defaultPath: name })
  if (canceled || !filePath) {
    return false
  }
  await writeFileDurable(durableWriteTempPath(filePath), filePath, contents, 0o600)
  return true
}
