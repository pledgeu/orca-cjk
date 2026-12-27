import { minimumDocumentCalls, type CjkWorkspaceTool } from '#shared/orca-cjk'
import { checkPlan, parseCommand, patch, type Plan, type Script } from './commands'
import { summarizeCsv } from './csv-summary'
import { DocumentError, validateText } from './document-validation'
import { validateOutputs, type WorkspaceDocuments } from './documents'
import { runProgram } from './program'

type Command = ReturnType<typeof parseCommand>
type Tool = CjkWorkspaceTool

function preview(files: Map<string, string>, large: boolean) {
  return Array.from(files, ([name, text]) => {
    const limit = large ? (/\.csv$/i.test(name) ? 720 : 12000) : text.length
    const content = text.slice(0, limit)
    return { name, content, truncated: text.length > limit || undefined }
  })
}

export function createDocumentActions(documents: WorkspaceDocuments, signal: AbortSignal) {
  const sources = new Map(documents.names.map((name) => [name, documents.read(name)]))
  let draft = new Map<string, string>()
  let csvChecks: string[] = []
  let plan: Plan | undefined
  let previousProgram: Script | undefined
  let scripts: Partial<Record<Script['action'], Script>> = {}
  let failedAction: string | undefined
  const multiTable = minimumDocumentCalls(documents.names) === 3
  let observation: string | undefined
  let verified = false
  let computed = false
  let feedback: string | undefined
  let blocked = false
  let decision: { action: 'finish' | 'answer' | 'stop'; summary: string } | undefined
  let tool: Tool | undefined

  function missing() {
    return plan?.outputs.filter((name) => !draft.has(name)) ?? []
  }

  function commit(updates: [string, string][], replace = false) {
    validateOutputs(updates)
    if (plan && updates.some(([name]) => !plan?.outputs.includes(name))) {
      throw new DocumentError('请仅写入计划中列出的文件。')
    }
    const next = new Map(replace ? [] : draft)
    for (const [name, text] of updates) {
      next.set(name, text)
    }
    validateOutputs([...next])
    const checks = [...next]
      .filter(([name]) => /\.csv$/i.test(name))
      .map(([name, text]) => `${name} · ${summarizeCsv(text)}`)
    draft = next
    csvChecks = checks
    verified = false
  }

  function requireComplete() {
    if (!draft.size || missing().length) {
      throw new DocumentError(`请先生成全部文件。尚缺 ${missing().join('、') || '草稿'}。`)
    }
    if ((plan || multiTable) && !computed) {
      throw new DocumentError('请用 run 执行计算并生成文件。')
    }
  }

  async function execute(script: Script) {
    if (!plan) {
      throw new DocumentError('先用 plan 拆解任务并列出预期文件。程序可以直接写在 plan 下一行。')
    }
    const verify = script.action === 'verify'
    verified = false
    if (verify) {
      requireComplete()
    }
    validateText('program.txt', script.code)
    const prior = scripts[script.action]
    scripts[script.action] = script
    previousProgram = script
    observation = undefined
    tool = { ...script, plan: tool?.plan }
    const files = new Map([...sources, ...draft])
    const { reads, writes, assertions, log } = await runProgram(script.code, files, signal, verify)
    signal.throwIfAborted()
    validateText('log.txt', log)
    tool.log = log
    tool.reads = reads
    tool.assertions = assertions
    if (verify) {
      const skipped = [...draft.keys()].filter((name) => !reads.includes(name))
      if (
        writes.size ||
        !assertions ||
        skipped.length ||
        !reads.some((name) => sources.has(name))
      ) {
        throw new DocumentError(
          `验证须只读，读取来源和每份交付物并执行独立 assert。未读取的交付物：${skipped.join('、') || '无'}。`
        )
      }
      tool.verified = true
      verified = true
    } else if (writes.size) {
      commit([...writes])
      computed = true
      tool.writes = [...writes.keys()]
    } else if (prior) {
      scripts.run = prior
    }
    observation = log || '程序已运行，没有打印信息。'
    return [
      tool.plan?.map((item, i) => `${i + 1}. ${item}`).join('\n'),
      `${verify ? '只读核验通过' : '已运行程序'} · ${script.title} · ${assertions} 项断言`,
      tool.writes?.length && `已生成草稿 · ${tool.writes.join('、')}`,
      ...(writes.size ? csvChecks : [])
    ]
      .filter(Boolean)
      .join('\n')
  }

  async function apply(item: Command) {
    if (item.action === 'stop' || (item.action === 'answer' && !draft.size && !plan)) {
      decision = item
      return item.action === 'stop' ? '需要补充资料。' : '已阅读资料，未生成文件。'
    }
    if (item.action === 'inspect') {
      const text = draft.get(item.name) ?? sources.get(item.name)
      if (text === undefined) {
        throw new DocumentError('只能查看本轮来源或已有草稿。')
      }
      const lines = text.split(/\r\n?|\n/)
      const end = Math.min(lines.length, item.start - 1 + item.count)
      if (end < item.start) {
        throw new DocumentError(`文档共 ${lines.length} 行。`)
      }
      observation = lines
        .slice(item.start - 1, end)
        .join('\n')
        .slice(0, 16000)
      const title = `${item.name} · ${item.start}–${end} / ${lines.length}`
      tool = { action: 'inspect', title, reads: [item.name] }
      return `已查看 · ${title}`
    }
    if (item.action === 'plan') {
      checkPlan(item, sources)
      if ([...draft.keys()].some((name) => !item.outputs.includes(name))) {
        throw new DocumentError('更新计划时需保留已有草稿的文件名。')
      }
      plan = { steps: item.steps, outputs: item.outputs }
      previousProgram = undefined
      scripts = {}
      computed = false
      verified = false
      tool = { action: 'plan', title: '任务计划', plan: plan.steps }
      if (item.code) {
        return execute({ action: 'run', title: plan.steps[0], code: item.code })
      }
      return `任务计划\n${plan.steps.map((step, i) => `${i + 1}. ${step}`).join('\n')}`
    }
    if (item.action === 'run' || item.action === 'verify') {
      return execute(item)
    }
    if (item.action === 'patch') {
      const script = patch(
        item.target ? scripts[item.target] : previousProgram,
        item.find,
        item.replace
      )
      const receipt = await execute(script)
      const check = scripts.verify
      const edit = tool
      if (script.action !== 'run' || !edit?.writes?.length || !check || missing().length) {
        return receipt
      }
      try {
        return [receipt, await execute(check)].join('\n')
      } finally {
        if (tool && tool !== edit) {
          tool.editedCode = edit.code
          tool.writes = edit.writes
        }
      }
    }
    if (item.action === 'draft' || item.action === 'revise') {
      if (item.action === 'revise' && item.files.some(({ name }) => !draft.has(name))) {
        throw new DocumentError('revise 只能修改已有草稿。')
      }
      if (
        (plan ||
          multiTable ||
          item.files.filter((f) => /\.(csv|json)$/i.test(f.name)).length > 1) &&
        item.action === 'draft'
      ) {
        throw new DocumentError(
          '多表任务需先 plan 并运行程序。已有计划可用 // run 生成草稿，局部修订用 revise。'
        )
      }
      commit(
        item.files.map(({ name, content }) => [name, content]),
        item.action === 'draft'
      )
      const title = item.action === 'draft' ? '草稿格式检查通过，待复核' : '已修订'
      const writes = item.files.map(({ name }) => name)
      tool = { action: item.action, title, writes }
      return [`${title} · ${writes.join('、')}`, ...csvChecks].join('\n')
    }
    if (item.action !== 'finish') {
      throw new DocumentError('已有计划或文件，请完成核验后用 finish。')
    }
    if (item.code) {
      const receipt = await execute({ action: 'verify', title: item.check, code: item.code })
      decision = { action: 'finish', summary: item.summary }
      return receipt
    }
    requireComplete()
    if ((plan || multiTable) && !verified) {
      throw new DocumentError('尚未用 verify 核验当前版本。请执行只读验证程序。')
    }
    decision = item
    tool = { action: 'finish', title: '模型复核' }
    return `模型复核 · ${item.check}`
  }

  function emitTool(record: (tool: Tool) => void) {
    if (signal.aborted) {
      return
    }
    if (tool) {
      record({ ...tool, error: feedback })
    } else if (feedback) {
      record({ action: 'invalid', title: '工具调用', error: feedback })
    }
  }

  function next(remaining: number) {
    if (!plan) {
      return draft.size
        ? '核对后 finish，需修订用 revise'
        : '复杂任务用 plan 加程序，简单写作用 draft，仅问答用 answer'
    }
    if (missing().length || !computed) {
      return '用 patch 局部修正，或首行 // run 后换行写 JS 生成剩余文件。已有草稿保留。'
    }
    if (!verified && remaining === 1) {
      return '最后一次请求。首行单行 finish JSON 含 check 和 summary，下一行起写只读 JS 验证所有结果。仅通过才会提交。'
    }
    return verified
      ? '只读核验已通过，确认无误用 finish'
      : '首行只写 // verify，下一行起写只读 JS 复算并校验所有输出。要修正计算脚本用 target 为 run 的 patch。'
  }

  return {
    input(task: string, remaining: number) {
      return JSON.stringify({
        task,
        sources: preview(sources, !!plan),
        plan,
        draft: preview(draft, !!plan),
        missing: missing(),
        csvChecks,
        previousProgram:
          !verified && (feedback || previousProgram?.action === 'verify')
            ? previousProgram
            : undefined,
        generation:
          !verified && previousProgram !== scripts.run && (feedback || !computed)
            ? scripts.run
            : undefined,
        observation,
        feedback,
        next: next(remaining),
        requestsIncludingThisOne: remaining
      })
    },
    async receive(text: string, record: (tool: Tool) => void) {
      tool = undefined
      try {
        const receipt = await apply(parseCommand(text))
        feedback = undefined
        failedAction = undefined
        return receipt
      } catch (error) {
        signal.throwIfAborted()
        const previous = feedback
        feedback = error instanceof DocumentError ? error.message : '操作未通过校验，请修正。'
        if (draft.size) {
          feedback += ' 已保留上次通过格式校验的草稿。'
        }
        blocked = previous === feedback && failedAction === text
        failedAction = text
        return `${blocked ? '连续校验失败' : '待修正'} · ${feedback}`
      } finally {
        emitTool(record)
      }
    },
    get blocked() {
      return blocked
    },
    get decision() {
      return decision
    },
    save(signal: AbortSignal) {
      if (!draft.size || decision?.action !== 'finish' || ((plan || multiTable) && !verified)) {
        throw new DocumentError('未完成复核。')
      }
      return documents.save(draft, signal)
    }
  }
}
