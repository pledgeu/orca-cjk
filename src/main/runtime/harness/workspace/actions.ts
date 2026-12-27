import { minimumDocumentCalls, type CjkWorkspaceTool } from '#shared/orca-cjk'
import * as commands from './commands'
import { summarizeCsv } from './csv-summary'
import { DocumentError, validateText } from './document-validation'
import { validateOutputs, type WorkspaceDocuments } from './documents'
import { runProgram } from './program'

type Command = ReturnType<typeof commands.parseCommand>
type Tool = CjkWorkspaceTool

class DocumentActions {
  private readonly sources: Map<string, string>
  private draft = new Map<string, string>()
  private csvChecks: string[] = []
  private plan: commands.Plan | undefined
  private previousProgram: commands.Script | undefined
  private scripts: Partial<Record<commands.Script['action'], commands.Script>> = {}
  private failedAction: string | undefined
  private readonly multiTable: boolean
  private observation: string | undefined
  private verified = false
  private computed = false
  private feedback: string | undefined
  blocked = false
  decision: { action: 'finish' | 'answer' | 'stop'; summary: string } | undefined
  private tool: Tool | undefined

  private readonly documents: WorkspaceDocuments
  private readonly signal: AbortSignal

  constructor(documents: WorkspaceDocuments, signal: AbortSignal) {
    this.documents = documents
    this.signal = signal
    this.sources = new Map(documents.names.map((name) => [name, documents.read(name)]))
    this.multiTable = minimumDocumentCalls(documents.names) === 3
  }

  private missing() {
    return this.plan?.outputs.filter((name) => !this.draft.has(name)) ?? []
  }

  private commit(updates: [string, string][], replace = false) {
    validateOutputs(updates)
    if (this.plan && updates.some(([name]) => !this.plan?.outputs.includes(name))) {
      throw new DocumentError('请仅写入计划中列出的文件。')
    }
    const next = new Map(replace ? [] : this.draft)
    for (const [name, text] of updates) {
      next.set(name, text)
    }
    validateOutputs([...next])
    const checks = [...next]
      .filter(([name]) => /\.csv$/i.test(name))
      .map(([name, text]) => `${name} · ${summarizeCsv(text)}`)
    this.draft = next
    this.csvChecks = checks
    this.verified = false
  }

  private requireComplete() {
    if (!this.draft.size || this.missing().length) {
      throw new DocumentError(`请先生成全部文件。尚缺 ${this.missing().join('、') || '草稿'}。`)
    }
    if ((this.plan || this.multiTable) && !this.computed) {
      throw new DocumentError('请用 run 执行计算并生成文件。')
    }
  }

  private async execute(script: commands.Script) {
    if (!this.plan) {
      throw new DocumentError('先用 plan 拆解任务并列出预期文件。程序可以直接写在 plan 下一行。')
    }
    const verify = script.action === 'verify'
    this.verified = false
    if (verify) {
      this.requireComplete()
    }
    validateText('program.txt', script.code)
    const prior = this.scripts[script.action]
    this.scripts[script.action] = script
    this.previousProgram = script
    this.observation = undefined
    this.tool = { ...script, plan: this.tool?.plan }
    const files = new Map([...this.sources, ...this.draft])
    const { reads, writes, assertions, log } = await runProgram(
      script.code,
      files,
      this.signal,
      verify
    )
    this.signal.throwIfAborted()
    validateText('log.txt', log)
    this.tool.log = log
    this.tool.reads = reads
    this.tool.assertions = assertions
    if (verify) {
      const skipped = [...this.draft.keys()].filter((name) => !reads.includes(name))
      if (
        writes.size ||
        !assertions ||
        skipped.length ||
        !reads.some((name) => this.sources.has(name))
      ) {
        throw new DocumentError(
          `验证须只读，读取来源和每份交付物并执行独立 assert。未读取的交付物：${skipped.join('、') || '无'}。`
        )
      }
      this.tool.verified = true
      this.verified = true
    } else if (writes.size) {
      this.commit([...writes])
      this.computed = true
      this.tool.writes = [...writes.keys()]
    } else if (prior) {
      this.scripts.run = prior
    }
    this.observation = log || '程序已运行，没有打印信息。'
    return [
      this.tool.plan?.map((item, i) => `${i + 1}. ${item}`).join('\n'),
      `${verify ? '只读核验通过' : '已运行程序'} · ${script.title} · ${assertions} 项断言`,
      this.tool.writes?.length && `已生成草稿 · ${this.tool.writes.join('、')}`,
      ...(writes.size ? this.csvChecks : [])
    ]
      .filter(Boolean)
      .join('\n')
  }

  private async apply(item: Command) {
    if (item.action === 'stop' || (item.action === 'answer' && !this.draft.size && !this.plan)) {
      this.decision = item
      return item.action === 'stop' ? '需要补充资料。' : '已阅读资料，未生成文件。'
    }
    if (item.action === 'inspect') {
      const text = this.draft.get(item.name) ?? this.sources.get(item.name)
      const { title, observation } = commands.inspect(text, item)
      this.observation = observation
      this.tool = { action: 'inspect', title, reads: [item.name] }
      return `已查看 · ${title}`
    }
    if (item.action === 'plan') {
      commands.checkPlan(item, this.sources)
      if ([...this.draft.keys()].some((name) => !item.outputs.includes(name))) {
        throw new DocumentError('更新计划时需保留已有草稿的文件名。')
      }
      this.plan = { steps: item.steps, outputs: item.outputs }
      this.previousProgram = undefined
      this.scripts = {}
      this.computed = false
      this.verified = false
      this.tool = { action: 'plan', title: '任务计划', plan: this.plan.steps }
      if (item.code) {
        return this.execute({ action: 'run', title: this.plan.steps[0], code: item.code })
      }
      return `任务计划\n${this.plan.steps.map((step, i) => `${i + 1}. ${step}`).join('\n')}`
    }
    if (item.action === 'run' || item.action === 'verify') {
      return this.execute(item)
    }
    if (item.action === 'patch') {
      const script = commands.patch(
        item.target ? this.scripts[item.target] : this.previousProgram,
        item.find,
        item.replace
      )
      const receipt = await this.execute(script)
      const check = this.scripts.verify
      const edit = this.tool
      if (script.action !== 'run' || !edit?.writes?.length || !check || this.missing().length) {
        return receipt
      }
      try {
        return [receipt, await this.execute(check)].join('\n')
      } finally {
        if (this.tool && this.tool !== edit) {
          this.tool.editedCode = edit.code
          this.tool.writes = edit.writes
        }
      }
    }
    if (item.action === 'draft' || item.action === 'revise') {
      if (item.action === 'revise' && item.files.some(({ name }) => !this.draft.has(name))) {
        throw new DocumentError('revise 只能修改已有草稿。')
      }
      if (
        (this.plan ||
          this.multiTable ||
          item.files.filter((f) => /\.(csv|json)$/i.test(f.name)).length > 1) &&
        item.action === 'draft'
      ) {
        throw new DocumentError(
          '多表任务需先 plan 并运行程序。已有计划可用 // run 生成草稿，局部修订用 revise。'
        )
      }
      this.commit(
        item.files.map(({ name, content }) => [name, content]),
        item.action === 'draft'
      )
      const title = item.action === 'draft' ? '草稿格式检查通过，待复核' : '已修订'
      const writes = item.files.map(({ name }) => name)
      this.tool = { action: item.action, title, writes }
      return [`${title} · ${writes.join('、')}`, ...this.csvChecks].join('\n')
    }
    if (item.action !== 'finish') {
      throw new DocumentError('已有计划或文件，请完成核验后用 finish。')
    }
    if (item.code) {
      const receipt = await this.execute({ action: 'verify', title: item.check, code: item.code })
      this.decision = { action: 'finish', summary: item.summary }
      return receipt
    }
    this.requireComplete()
    if ((this.plan || this.multiTable) && !this.verified) {
      throw new DocumentError('尚未用 verify 核验当前版本。请执行只读验证程序。')
    }
    this.decision = item
    this.tool = { action: 'finish', title: '模型复核' }
    return `模型复核 · ${item.check}`
  }

  private emitTool(record: (tool: Tool) => void) {
    if (this.signal.aborted) {
      return
    }
    if (this.tool) {
      record({ ...this.tool, error: this.feedback })
    } else if (this.feedback) {
      record({ action: 'invalid', title: '工具调用', error: this.feedback })
    }
  }

  private next(remaining: number) {
    if (!this.plan) {
      return this.draft.size
        ? '核对后 finish，需修订用 revise'
        : '复杂任务用 plan 加程序，简单写作用 draft，仅问答用 answer'
    }
    if (this.missing().length || !this.computed) {
      return '用 patch 局部修正，或首行 // run 后换行写 JS 生成剩余文件。已有草稿保留。'
    }
    if (!this.verified && remaining === 1) {
      return '最后一次请求。首行单行 finish JSON 含 check 和 summary，下一行起写只读 JS 验证所有结果。仅通过才会提交。'
    }
    return this.verified
      ? '只读核验已通过，确认无误用 finish'
      : '首行只写 // verify，下一行起写只读 JS 复算并校验所有输出。要修正计算脚本用 target 为 run 的 patch。'
  }

  input(task: string, remaining: number) {
    return JSON.stringify({
      task,
      sources: commands.preview(this.sources, !!this.plan),
      plan: this.plan,
      draft: commands.preview(this.draft, !!this.plan),
      missing: this.missing(),
      csvChecks: this.csvChecks,
      previousProgram:
        !this.verified && (this.feedback || this.previousProgram?.action === 'verify')
          ? this.previousProgram
          : undefined,
      generation:
        !this.verified &&
        this.previousProgram !== this.scripts.run &&
        (this.feedback || !this.computed)
          ? this.scripts.run
          : undefined,
      observation: this.observation,
      feedback: this.feedback,
      next: this.next(remaining),
      requestsIncludingThisOne: remaining
    })
  }

  async receive(text: string, record: (tool: Tool) => void) {
    this.tool = undefined
    try {
      const receipt = await this.apply(commands.parseCommand(text))
      this.feedback = undefined
      this.failedAction = undefined
      return receipt
    } catch (error) {
      this.signal.throwIfAborted()
      const previous = this.feedback
      this.feedback = error instanceof DocumentError ? error.message : '操作未通过校验，请修正。'
      if (this.draft.size) {
        this.feedback += ' 已保留上次通过格式校验的草稿。'
      }
      this.blocked = previous === this.feedback && this.failedAction === text
      this.failedAction = text
      return `${this.blocked ? '连续校验失败' : '待修正'} · ${this.feedback}`
    } finally {
      this.emitTool(record)
    }
  }

  save(signal: AbortSignal) {
    if (
      !this.draft.size ||
      this.decision?.action !== 'finish' ||
      ((this.plan || this.multiTable) && !this.verified)
    ) {
      throw new DocumentError('未完成复核。')
    }
    return this.documents.save(this.draft, signal)
  }
}

export function createDocumentActions(documents: WorkspaceDocuments, signal: AbortSignal) {
  return new DocumentActions(documents, signal)
}
