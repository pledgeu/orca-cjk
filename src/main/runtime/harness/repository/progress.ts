import type { CjkWorkspaceTool } from '#shared/orca-cjk'
import { safeOutput } from './tools'

type Command = NonNullable<CjkWorkspaceTool['commands']>[number]

function recovery(command: Command): string {
  const { name, output } = command
  if (output.includes('(timeout)')) {
    return '命令超时。先限定到失败模块或最小输入，排除等待交互，再分段运行。'
  }
  if (name === 'edit_file') {
    return '定位当前文件的准确行段，读取上下文后用唯一的较小片段替换，勿重复旧匹配。'
  }
  if (/No module named|ModuleNotFoundError|ImportError:/.test(output)) {
    return '先检查工作目录、导入路径和 .deps 中的包。仅缺包时从 vendor 离线安装，随后复测导入。'
  }
  if (/Operation not permitted|Permission denied|Read-only file system/i.test(output)) {
    return '检查是否访问了项目外路径。改用相对路径或 $TMPDIR，保持隔离。'
  }
  if (/not found|No such file or directory/i.test(output)) {
    return '从项目根目录列出相关路径，核对文件名和可用命令，再改用现有文件或 Python 标准库。'
  }
  if (name === 'verify' && output.includes('一行 &&')) {
    return '验收命令格式不合规。勿用分号、换行、echo $? 或 ||。请仅用 verify 运行项目测试命令，其他样例可用 shell 单独检查。'
  }
  if (/独立验收未通过/.test(output)) {
    return '核对原始测试与交付测试差异，先修复失败用例对应的实现，再执行完整验证。'
  }
  if (/AssertionError|FAIL:|FAILED \(/.test(output)) {
    return '对照失败断言的预期和实际值，定位第一个分歧。在旧版复现后修实现，先跑受影响用例再跑完整检查。'
  }
  if (name === 'verify') {
    return '核对测试路径、运行数量及退出码，移除会遮掩失败的命令，再验证最新改动。'
  }
  return '把失败步骤拆开，先用最小只读命令核查假设，再尝试不同的修复。'
}

// Shell summaries guide the next action. Only verifyProject may certify the files.
function testSummary({ name, input, output }: Command) {
  if (name !== 'shell') {
    return
  }
  if (/\bunittest\b/.test(input)) {
    const m = [...output.matchAll(/^Ran (\d+) tests? in [\d.]+s\s*^(OK\b|FAILED\b)/gm)].at(-1)
    if (m && Number(m[1])) {
      return { count: Number(m[1]), passed: m[2] === 'OK' }
    }
  }
  if (/\bpytest\b/.test(input)) {
    const m = output.match(/\b(\d+) (failed|passed)\b/)
    if (m && Number(m[1])) {
      return {
        count: Number(m[1]),
        passed: m[2] === 'passed' && !/\b\d+ (?:failed|errors?)\b/.test(output)
      }
    }
  }
  return undefined
}

export function hasFailedTest(input: string, output: string) {
  return (
    /\b(?:unittest|pytest)\b/.test(input) &&
    /^(?:FAILED \(|FAIL: test_|ERROR: test_|FAILED tests?\/)|\b[1-9]\d* (?:failed|errors?)\b/m.test(
      output
    )
  )
}

export function createProgress(root: string) {
  const writes = new Set<string>()
  let plan: string[] = []
  let stage = '了解需求和相关代码，确认复现步骤'
  let failing = 0
  let failureDetail = ''
  let sinceFailure = 0
  let passing = 0
  let sinceChange = 0
  function evidence() {
    return [
      failing && `曾观察到失败报告（${failing} 项测试）`,
      failureDetail && `上次失败节选（仅供定位，可能已过期） ${failureDetail}`,
      passing && `Shell 最近报告通过（${passing} 项测试，仍需 verify）`
    ]
      .filter(Boolean)
      .join('。')
  }
  function track(command: Command, verified: boolean) {
    const report = testSummary(command)
    if (report?.passed && command.ok) {
      failureDetail = ''
      sinceFailure = 0
    } else if (
      report?.passed === false ||
      ((command.name === 'shell' || command.name === 'verify') &&
        /^(?:FAIL|ERROR): test_|^FAILED (?:tests?\/|\()/m.test(command.output))
    ) {
      const lines = command.output.split('\n')
      const cause = lines.find((line) =>
        /^(?:[\w.]+(?:Error|Exception):|E +(?:assert|\w+Error))/.test(line)
      )
      const cases = lines
        .filter((line) => /^(?:(?:FAIL|ERROR): |FAILED |ERROR tests?\/)/.test(line))
        .slice(0, 3)
      const detail = [cause, ...cases]
        .filter(Boolean)
        .map((line) => line?.slice(0, 140))
        .join(' / ')
      failureDetail = detail || '测试报告失败，请缩小范围后查看断言'
      sinceFailure = 0
    } else if (failureDetail) {
      sinceFailure++
    }
    if (
      verified ||
      command.name === 'verify' ||
      ['write_file', 'edit_file'].includes(command.name) ||
      (!command.ok && !report)
    ) {
      passing = 0
      sinceChange = 0
    } else if (report) {
      if (report.passed && command.ok) {
        passing = report.count
      } else {
        if (!report.passed) {
          failing = Math.max(failing, report.count)
        }
        passing = 0
      }
      sinceChange = 0
    } else if (passing) {
      sinceChange++
    }
    return report
  }
  function next(verified: boolean) {
    if (verified) {
      return '已验证当前版本，请总结。'
    }
    if (passing) {
      return '若已完成要求，请立即用 verify 复跑完整测试和必要样例。已有复现记录时无需重建旧版、重读整个仓库。若仍缺目标，先明确该缺口，只处理它。'
    }
    return stage
  }
  let obstacle = ''
  let previous = ''
  let repetitions = 0
  let plansOnly = 0
  const reads = new Set<string>()
  let inspections = 0
  let edits = 0
  let duplicates = 0
  let noted = 0

  function setPlan(id: string, args: Record<string, unknown>, tool: CjkWorkspaceTool) {
    const text = (key: string) =>
      safeOutput(String(args[key]), root).replace(/\s+/g, ' ').trim().slice(0, 200)
    const done = text('completed')
    const next = text('next')
    plan = [done && `已做 ${done}`, `当前 ${text('current')}`, next && `待做 ${next}`].filter(
      Boolean
    )
    tool.plan = plan
    plansOnly++
    const output = '计划已记录。请执行当前步骤，计划不代替验证。'
    tool.commands?.push({ id, name: 'update_plan', input: plan.join('\n'), output, ok: true })
    return JSON.stringify({ plan, note: output })
  }

  function record(command: Command, digest: string, verified: boolean, fullOutput?: string) {
    const { name, input, ok } = command
    const report = track(fullOutput ? { ...command, output: fullOutput } : command, verified)
    if (ok && (name === 'read_file' || name === 'shell')) {
      inspections++
      duplicates = reads.has(digest) ? duplicates + 1 : 0
    } else if (ok && (name === 'write_file' || name === 'edit_file')) {
      edits++
      inspections = 0
      duplicates = 0
      reads.clear()
    }
    if (ok && name === 'shell') {
      reads.add(digest)
    }
    if (ok && name === 'read_file' && !verified) {
      if (!reads.has(digest)) {
        reads.add(digest)
        plansOnly = 0
      }
      return ''
    }
    plansOnly = 0
    if (!ok) {
      repetitions = previous === digest ? repetitions + 1 : 1
      previous = digest
      obstacle = recovery(command)
      stage = `处理 ${name} 失败。`
      if (repetitions >= 2) {
        return `同一失败再次出现。更新计划并切换方法，勿原样重试。${obstacle}`
      }
      return obstacle
    }
    previous = ''
    repetitions = 0
    if (verified) {
      stage = '验证已通过，直接总结'
      obstacle = ''
    } else if (name === 'write_file' || name === 'edit_file') {
      writes.add(input)
      stage = '检查修复效果，复查改动并运行 verify'
      obstacle = ''
    } else if (report) {
      obstacle = ''
      stage = report.passed ? '复核结果并验收' : '定位首个失败断言，区分预期的旧版复现和当前缺陷。'
    } else if (name === 'shell') {
      stage = obstacle ? '核对诊断结果，修复后重跑失败步骤' : '核对已完成的工作，完成剩余修改和验证'
    }
    return ''
  }
  return {
    setPlan,
    record,
    guidance(verified: boolean) {
      if (verified) {
        return ''
      }
      if (failureDetail && (sinceFailure === 0 || (sinceFailure >= 3 && inspections >= 3))) {
        return `[执行提示] ${failureDetail}。用例失败可被管道掩盖。若在复现旧缺陷，现在修改实现；否则聚焦首个失败用例，对照约束修复后同批复测。无需重新遍历仓库。`
      }
      if (duplicates >= 2) {
        return '[执行提示] 多次得到相同结果。明确未解决的约束，改用最小反例或直接修复，不要重复检查。'
      }
      if (passing && sinceChange % 2 === 0) {
        return `[执行提示] ${evidence()}。${next(false)}`
      }
      if (!edits && inspections >= 4 && !noted) {
        noted++
        return '[执行提示] 若契约和入口已清楚，现在即可写能区分正确与错误实现的用例并同批运行。仍有依赖时只查缺项。'
      }
      if (edits && inspections === 0 && edits % 3 === 0 && !obstacle) {
        return '[执行提示] 可一次调用多个工具完成关联文件。对照未覆盖的要求检查反例，最后同批 verify，系统会列出改动。'
      }
      return ''
    },
    steps(verified: boolean) {
      return [evidence(), next(verified)].filter(Boolean)
    },
    describe(verified: boolean) {
      return [
        plan.length && `先前计划（可能已过时，以后续工具结果为准） ${plan.join(' / ')}`,
        writes.size &&
          `文件工具写过 ${[...writes]
            .slice(-12)
            .map((p) => p.slice(0, 120))
            .join(', ')}`,
        evidence(),
        verified ? next(true) : `当前版本未验证。${next(false)}`,
        obstacle && `最近的失败处理建议 ${obstacle}`
      ]
        .filter(Boolean)
        .join('\n')
    },
    get blocked() {
      return repetitions >= 3 || plansOnly >= 3
    }
  }
}
