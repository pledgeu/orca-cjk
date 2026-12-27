import { appendFile, mkdir, readFile, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { CjkRun, CjkRunSummary } from '#shared/orca-cjk'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { isFileMissing } from '#shared/errors/errno-code'
import {
  durableWriteTempPath,
  syncDirectory,
  writeFileDurable
} from '../../../filesystem/durable-file-write'
import {
  eventFor,
  foldEvent,
  markInterrupted,
  readEvents,
  summarizeRun,
  withoutBodies
} from './events'

const idPattern = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i
const day = 86_400_000
type Index = { summary: CjkRunSummary; bodies: boolean }

export class RunLedger {
  private readonly directory: string
  private readonly index = new Map<string, Index>()
  private readonly writing = new Map<string, Promise<void>>()
  private readonly active = new Map<string, CjkRun>()
  private lastCheck = 0
  constructor(profileDirectory: string) {
    this.directory = join(profileDirectory, 'orca-cjk', 'runs')
  }

  private file(id: string, suffix = 'jsonl') {
    if (!idPattern.test(id)) {
      throw new Error('运行编号无效。')
    }
    return join(this.directory, `${id}.${suffix}`)
  }

  async load() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    const files = await readdir(this.directory, { withFileTypes: true })
    const ids = files
      .filter((f) => f.isFile() && f.name.endsWith('.jsonl'))
      .map((f) => f.name.slice(0, -6))
      .filter((id) => idPattern.test(id))
    await mapWithConcurrency(ids, 4, async (id) => {
      let cached: Index | undefined
      try {
        const data: Index = JSON.parse(await readFile(this.file(id, 'json'), 'utf8'))
        if (
          data?.summary?.id === id &&
          typeof data.summary.pinned === 'boolean' &&
          typeof data.bodies === 'boolean' &&
          Number.isFinite(data.summary.createdAt)
        ) {
          cached = data
        }
      } catch (error) {
        if (!(error instanceof SyntaxError || isFileMissing(error))) {
          throw error
        }
      }
      if (cached && cached.summary.status !== 'running') {
        this.index.set(id, cached)
        return
      }
      await this.recover(id, cached?.summary.pinned)
    })
    await this.expire()
  }

  private async recover(id: string, pinned = false) {
    const raw = await readFile(this.file(id), 'utf8')
    if (!raw.includes('\n')) {
      // An uncommitted first event never passed the dispatch barrier.
      await this.removeFiles(id)
      return
    }
    let last: CjkRun
    try {
      last = readEvents(id, raw)
    } catch {
      // Keep a damaged ledger for recovery without disabling every other run.
      console.warn('[orca-cjk] Cannot rebuild run index', id)
      return
    }
    if (last.status === 'running') {
      const run = markInterrupted(last)
      const data = `${raw.slice(0, raw.lastIndexOf('\n') + 1)}${JSON.stringify(eventFor(run, last))}\n`
      await this.replace(this.file(id), data)
      await this.writeIndex({ ...run, pinned })
    } else {
      await this.writeIndex({ ...last, pinned })
    }
  }

  private async expire() {
    const now = Date.now()
    if (now - this.lastCheck < day) {
      return
    }
    for (const { summary, bodies } of this.index.values()) {
      const { id, status, pinned, createdAt } = summary
      if (status === 'running') {
        continue
      }
      if (!pinned && now - createdAt > 90 * day) {
        await this.removeFiles(id)
      } else if (bodies && now - createdAt > 30 * day) {
        const stored = await this.read(id).catch(() => null)
        if (!stored) {
          console.warn('[orca-cjk] Cannot expire unreadable run', id)
          continue
        }
        const run = withoutBodies(stored)
        await this.replace(this.file(id), `${JSON.stringify(eventFor(run))}\n`)
        await this.writeIndex(run)
      }
    }
    this.lastCheck = now
  }

  private replace(file: string, data: string) {
    return writeFileDurable(durableWriteTempPath(file), file, data, 0o600)
  }

  private async writeIndex(run: CjkRun) {
    const item = { summary: summarizeRun(run), bodies: run.snapshot?.saveBodies !== false }
    await this.replace(this.file(run.id, 'json'), JSON.stringify(item))
    this.index.set(run.id, item)
  }

  record(run: CjkRun) {
    return runKeyedSerializedOperation(this.writing, run.id, async () => {
      const previous = this.active.get(run.id)
      if (!previous && this.index.has(run.id)) {
        throw new Error('历史运行不允许被覆盖。')
      }
      const event = eventFor(run, previous)
      if (!event) {
        return
      }
      await appendFile(this.file(run.id), `${JSON.stringify(event)}\n`, {
        mode: 0o600,
        flush: true,
        flag: previous ? 'a' : 'ax'
      })
      const snapshot = foldEvent(previous, event)
      this.active.set(run.id, snapshot)
      if (!previous) {
        await syncDirectory(this.directory)
      }
      if (!previous || run.status !== 'running') {
        await this.writeIndex(snapshot)
      } else {
        this.index.set(run.id, {
          summary: summarizeRun(snapshot),
          bodies: snapshot.snapshot?.saveBodies !== false
        })
      }
      if (run.status !== 'running') {
        this.active.delete(run.id)
      }
    })
  }

  private async read(id: string): Promise<CjkRun> {
    const cached = this.active.get(id)
    if (cached) {
      return cached
    }
    const run = readEvents(id, await readFile(this.file(id), 'utf8'))
    return { ...run, pinned: this.index.get(id)?.summary.pinned ?? false }
  }

  lastInterrupted() {
    const newest = Array.from(this.index.values(), (v) => v.summary).sort(
      (a, b) => b.createdAt - a.createdAt
    )[0]
    return newest?.status === 'interrupted' ? newest.id : undefined
  }

  async history(query?: { limit?: number; before?: string; workspaceId?: string }) {
    await this.expire()
    const all = Array.from(this.index.values(), (v) => v.summary)
      .filter((run) => query?.workspaceId === undefined || run.workspaceId === query.workspaceId)
      .sort(
        (a, b) =>
          Number(b.pinned) - Number(a.pinned) ||
          b.createdAt - a.createdAt ||
          b.id.localeCompare(a.id)
      )
    const start = query?.before ? all.findIndex((r) => r.id === query.before) + 1 : 0
    const limit = Math.min(200, Math.max(1, query?.limit ?? 50))
    return all.slice(start, start + limit)
  }

  async getRun(id: string) {
    await this.expire()
    return this.index.has(id) ? this.read(id) : null
  }

  private checkFinished(id: string) {
    if (!this.index.has(id) || this.index.get(id)?.summary.status === 'running') {
      throw new Error('运行不存在或尚未结束。')
    }
  }

  async pin(id: string, pinned: boolean) {
    this.checkFinished(id)
    await this.writeIndex({ ...(await this.read(id)), pinned })
  }

  private async removeFiles(id: string) {
    await rm(this.file(id), { force: true })
    await rm(this.file(id, 'json'), { force: true })
    this.index.delete(id)
    this.active.delete(id)
    await syncDirectory(this.directory)
  }

  async deleteRun(id: string) {
    this.checkFinished(id)
    await this.removeFiles(id)
  }
}
