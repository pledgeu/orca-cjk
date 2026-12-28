import type { CjkWorkspaceTool } from '#shared/orca-cjk'
import type { RepositoryProject } from './actions'
import { changes, sampleWorkingFiles } from './snapshot'
import { safeOutput } from './tools'

export function createActivity(project: RepositoryProject, signal: AbortSignal) {
  const baseline = new Map([...project.files].filter(([p]) => !p.startsWith('.deps/')))
  let previous: typeof baseline | undefined = baseline
  let quiet = 0
  let note = ''
  let stalled = false
  async function inspect(tool: CjkWorkspaceTool, verified: boolean) {
    const entries = tool.commands ?? []
    if (
      verified ||
      entries.some(
        (c) => c.name === 'verify' || (c.ok && ['write_file', 'edit_file'].includes(c.name))
      )
    ) {
      previous = undefined
      note = ''
      quiet = 0
      stalled = false
      return ''
    }
    if (baseline.size > 600 || !entries.some((c) => c.name === 'shell' || c.name === 'read_file')) {
      return ''
    }
    quiet++
    if (quiet % 3 !== 0) {
      return ''
    }
    const files = await sampleWorkingFiles(project.root, signal)
    if (!files) {
      return ''
    }
    const altered = changes(baseline, files)
    const stable = previous && changes(previous, files).length === 0
    previous = files
    const names = safeOutput(altered.slice(0, 8).join(', '), project.root).slice(0, 340)
    note = altered.length
      ? `工作副本相对起点有 ${altered.length} 个文件变化，包括 ${names}。`
      : '工作副本相对起点还没有文件变化。'
    stalled = !altered.length || !!stable
    if (!stalled) {
      quiet = 0
    }
    const focus = !stalled
      ? '检查最近改动的行为，完成尚缺的代码或回归测试。'
      : altered.length
        ? '两次抽查间文件未变。结合最近测试定位具体缺口，补一条能暴露漏项的断言或直接 verify。'
        : '停止全量复读。先把已经确定的一项规则落实为可运行的回归测试或最小实现。同类资料用程序批量提取，缺信息时只检查一个明确的疑点。'
    const message = `[工作区抽查，不含依赖] ${note}${focus}`
    tool.log = [tool.log, message].filter(Boolean).join('\n')
    return message
  }
  return {
    inspect,
    describe: () => note && `最近抽查（可能已过时，不含依赖）${note}`,
    get stalled() {
      return stalled
    }
  }
}
