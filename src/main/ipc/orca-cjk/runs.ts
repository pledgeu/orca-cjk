import { createHash, randomUUID } from 'node:crypto'
import type { CjkConnection, CjkRequest, CjkRun, CjkSkill } from '#shared/orca-cjk'
import { priceCjkRun } from '#shared/orca-cjk-cost'
import { loadConversation } from './conversation'
import type { WorkspaceDocuments } from '../../runtime/harness/workspace/documents'
import { createRepositoryJob } from '../../runtime/harness/repository/job'
import { createWorkspaceJob } from '../../runtime/harness/workspace/job'
import { createCollaboration } from '../../runtime/harness/collaboration'
import type { Retry } from '../../runtime/harness/collaboration-plan'
import type { RunLedger } from '../../runtime/harness/ledger/run-ledger'
import type { PriceBook } from '../../runtime/harness/budget/price-book'
import { sendToAllFullWindows } from '../../window/app-window-routing'
import { parseConfig, type CjkSettings } from './profile'

function digest(text: string) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

export class CjkRuns {
  private active?: ReturnType<typeof createCollaboration>
  private latest: CjkRun | null = null
  constructor(
    private profile: CjkSettings,
    private ledger: RunLedger,
    private prices: PriceBook,
    private availableSkills: () => Promise<CjkSkill[]>
  ) {}

  async load() {
    await this.ledger.load()
    const interrupted = this.ledger.lastInterrupted()
    if (interrupted) {
      this.latest = await this.ledger.getRun(interrupted).catch(() => null)
    }
  }

  ensureIdle() {
    if (this.active) {
      throw new Error('任务正在运行。请等待完成或先停止当前任务。')
    }
  }

  current() {
    return this.latest
  }

  async delete(id: string) {
    await this.ledger.deleteRun(id)
    if (this.latest?.id === id) {
      this.latest = null
    }
  }

  cancel(id: string, memberId?: string) {
    if (this.latest?.id === id) {
      this.active?.cancel(memberId)
    }
  }

  async retry(id: string, seq: number, repair = false) {
    this.ensureIdle()
    const source = await this.ledger.getRun(id)
    const snapshot = source?.snapshot
    const step = source?.steps.find((s) => s.seq === seq)
    if (
      !source?.retryable ||
      source.workspace ||
      source.workspaceId ||
      !snapshot ||
      !source.prompt ||
      !step ||
      source.promptDigest !== digest(source.prompt) ||
      typeof repair !== 'boolean'
    ) {
      throw new Error('无法重试，原始任务或正文不可用。')
    }
    const members =
      snapshot.mode === 'single'
        ? snapshot.members.slice(0, 1)
        : [...snapshot.members, snapshot.editor]
    const selected = new Set(members.flatMap((m) => m.skillIds))
    const saved = this.profile.profile().config?.skills ?? []
    const missing = snapshot.skills.some(
      (s) =>
        selected.has(s.id) &&
        !saved.some((current) => s.id === current.id && s.digest === current.digest)
    )
    const available = missing ? [...saved, ...(await this.availableSkills())] : saved
    const skills = snapshot.skills
      .filter((s) => selected.has(s.id))
      .map((s) => {
        const found = available.find(
          (current) => s.id === current.id && s.digest && current.digest === s.digest
        )
        if (!found) {
          throw new Error('原 Skill 已变更或不可用，无法按原配置重试。')
        }
        return { ...s, content: found.content }
      })
    return this.start(
      { ...snapshot, skills, prompt: source.prompt },
      { source, stepId: step.id, repair }
    )
  }

  async start(
    input: CjkRequest,
    retry?: Retry,
    documents?: WorkspaceDocuments,
    folder?: string
  ): Promise<CjkRun> {
    this.ensureIdle()
    const config = parseConfig(input)
    const { prompt, workspaceId, parentId } = input
    if (
      (input.repository === true) !== Boolean(folder) ||
      (folder && (!workspaceId || parentId !== undefined || documents || retry)) ||
      (input.documentsId !== undefined) !== Boolean(documents) ||
      ((documents || workspaceId !== undefined || parentId !== undefined) &&
        (retry || config.mode !== 'single'))
    ) {
      throw new Error('请使用单模型发起新的对话或文档任务。')
    }
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 64_000) {
      throw new Error('请填写任务，最多 64,000 字符。')
    }
    if (/\bsk-[\w-]{16,}/i.test(prompt)) {
      throw new Error('请从任务中移除凭据。')
    }
    const participants =
      config.mode === 'single' ? config.members.slice(0, 1) : [...config.members, config.editor]
    const connections = new Map<string, CjkConnection>()
    const versions = this.profile.profile().keys
    const bindings: (string | undefined)[][] = []
    for (const keyId of new Set(participants.map((m) => m.keyId ?? 'default'))) {
      const connection = await this.profile.connection(keyId)
      connections.set(keyId, connection)
      bindings.push([keyId, connection.baseUrl, versions.find((k) => k.id === keyId)?.revision])
    }
    const connectionDigest = digest(JSON.stringify(bindings))
    if (retry && connectionDigest !== retry.source.connectionDigest) {
      throw new Error('原连接已变更，请重新创建任务。')
    }
    const history = await loadConversation(
      this.ledger,
      input,
      connectionDigest,
      config.saveBodies !== false
    )
    const prices = await this.prices.list()
    const id = randomUUID()
    const promptDigest = digest(prompt)
    const publish = async (state: CjkRun) => {
      const run = priceCjkRun(
        {
          ...state,
          workspaceId,
          parentId,
          connectionDigest,
          promptDigest,
          retryable: !workspaceId && !documents && config.saveBodies !== false
        },
        prices
      )
      this.latest = run
      try {
        await this.ledger.record(run)
        if (run.status !== 'running') {
          await this.profile.recordCapabilities(run).catch(() => undefined)
        }
      } finally {
        sendToAllFullWindows('orcaCjk:progress', run)
      }
    }
    const request = { ...config, prompt }
    const job = folder
      ? createRepositoryJob(id, connections, request, publish, folder)
      : documents
        ? createWorkspaceJob(id, connections, request, publish, documents, history)
        : createCollaboration(id, connections, request, publish, retry, history)
    if (!workspaceId && !retry && config.sensitivity !== 'sensitive') {
      await this.profile.saveConfig(config)
    }
    this.active = job
    void this.execute(job, id, publish)
    const first = this.latest
    if (!first || first.id !== id) {
      throw new Error('无法创建运行记录。')
    }
    return first
  }

  private async execute(
    job: ReturnType<typeof createCollaboration>,
    id: string,
    publish: (state: CjkRun) => Promise<void>
  ) {
    try {
      await job.run()
    } catch {
      if (this.latest?.id === id) {
        await publish({
          ...this.latest,
          status: 'failed',
          finishedAt: Date.now(),
          seq: this.latest.seq + 1,
          errorCode: 'unexpected',
          error: '任务意外中断。已发出的请求可能计费。'
        }).catch(() => undefined)
      }
    } finally {
      this.active = undefined
    }
  }
}
