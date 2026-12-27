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

export function createProgress(root: string) {
  const writes = new Set<string>()
  let plan: string[] = []
  let stage = '了解需求和相关代码，确认复现步骤'
  let obstacle = ''
  let previous = ''
  let repetitions = 0
  let plansOnly = 0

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

  function record(command: Command, digest: string, verified: boolean) {
    plansOnly = 0
    const { name, input, ok } = command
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
    if (name === 'read_file' && !verified) {
      return ''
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
    } else if (name === 'shell') {
      stage = obstacle ? '核对诊断结果，修复后重跑失败步骤' : '核对已完成的工作，完成剩余修改和验证'
    }
    return ''
  }
  return {
    setPlan,
    record,
    describe(verified: boolean) {
      return [
        plan.length && `模型计划（自述） ${plan.join(' / ')}`,
        writes.size &&
          `文件工具写过 ${[...writes]
            .slice(-12)
            .map((p) => p.slice(0, 120))
            .join(', ')}`,
        verified ? '已验证当前版本，请总结。' : `当前版本未验证。${stage}`,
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
