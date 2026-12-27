import type { CjkRequest } from '#shared/orca-cjk'
import type { ChatMessage } from '../../runtime/harness/gateway'
import type { RunLedger } from '../../runtime/harness/ledger/run-ledger'

export async function loadConversation(
  ledger: RunLedger,
  { workspaceId, parentId }: CjkRequest,
  connectionDigest: string,
  saveBodies: boolean
): Promise<ChatMessage[]> {
  if (
    workspaceId !== undefined &&
    (typeof workspaceId !== 'string' || !workspaceId.trim() || workspaceId.length > 8192)
  ) {
    throw new Error('工作区无效。')
  }
  if (parentId === undefined) {
    return []
  }
  if (!workspaceId || !saveBodies || typeof parentId !== 'string' || !parentId) {
    throw new Error('当前设置不支持继续此对话，请新建对话。')
  }
  const messages: ChatMessage[] = []
  let remaining = 64_000
  let id: string | undefined = parentId
  while (id && messages.length < 24) {
    const run = await ledger.getRun(id)
    if (
      !run?.answer ||
      !run.prompt ||
      run.status !== 'completed' ||
      run.workspaceId !== workspaceId ||
      run.connectionDigest !== connectionDigest
    ) {
      if (messages.length) {
        break
      }
      throw new Error('上文已不可用或连接发生变化，请新建对话。')
    }
    remaining -= run.prompt.length + run.answer.length
    if (remaining < 0) {
      if (messages.length) {
        break
      }
      throw new Error('上一轮内容过长，请新建对话并附上需要的片段。')
    }
    messages.unshift(
      { role: 'user', content: run.prompt },
      { role: 'assistant', content: run.answer }
    )
    id = run.parentId
  }
  return messages
}
