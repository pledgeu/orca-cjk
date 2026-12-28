import { setTimeout as delay } from 'node:timers/promises'
import type { CjkConnection, CjkRequest, CjkRun, CjkStep } from '#shared/orca-cjk'
import { completeChat, GatewayError, type ChatMessage, type NativeTools } from './gateway'
import type { ChatResult } from './gateway-response'

type Assignment = {
  native?: NativeTools
  messages: ChatMessage[]
  receive?: (text: string, result: ChatResult) => string | Promise<string>
  parse?: (text: string) => CjkStep['reviews']
}

export type Progress = (run: CjkRun) => void | Promise<void>

export function createScheduler(
  state: CjkRun,
  config: CjkRequest,
  gateways: ReadonlyMap<string, CjkConnection>,
  onProgress: Progress
) {
  const active = new Map<CjkStep, AbortController>()
  const unconfirmed = new Set<CjkStep>()
  let wake = new AbortController()
  let stopped = false
  let ledgerFailed = false
  const keys = createKeySchedule(config.maxWaitMs ?? 30_000, wakeWorkers)

  async function publish() {
    state.seq++
    try {
      await onProgress(structuredClone(state))
      return true
    } catch {
      ledgerFailed = true
      wake.abort()
      return false
    }
  }

  function wakeWorkers() {
    wake.abort()
    wake = new AbortController()
  }

  function rollbackIntent(step: CjkStep) {
    if (unconfirmed.delete(step)) {
      step.sent = false
      step.billed = 'none'
      state.calls--
    }
  }

  function cancel(memberId?: string) {
    if (state.status !== 'running' || stopped) {
      return
    }
    stopped = memberId === undefined
    let changed = stopped
    for (const step of state.steps) {
      if (memberId !== undefined && step.memberId !== memberId) {
        continue
      }
      if (step.status === 'queued' || step.status === 'running') {
        changed = true
        rollbackIntent(step)
        step.status = 'cancelled'
        step.finishedAt = Date.now()
        active.get(step)?.abort()
      }
    }
    if (!changed) {
      return
    }
    wakeWorkers()
    void publish()
  }

  function assertAvailable(step: CjkStep) {
    if (ledgerFailed) {
      throw new GatewayError('无法保存运行记录，未发送请求。', undefined, undefined, 'ledger')
    }
    keys.check(step.keyId)
  }

  async function waitForKey(step: CjkStep, signal: AbortSignal) {
    while (!signal.aborted && !ledgerFailed && !keys.isPaused(step.keyId)) {
      const wait = keys.remaining(step.keyId)
      if (wait <= 0) {
        break
      }
      await delay(wait, undefined, { signal: wake.signal }).catch(() => undefined)
    }
    signal.throwIfAborted()
    assertAvailable(step)
  }

  async function dispatch(step: CjkStep, assign: (step: CjkStep) => Assignment) {
    const controller = new AbortController()
    const { signal } = controller
    active.set(step, controller)
    try {
      assertAvailable(step)
      if (state.attempted >= config.maxCalls) {
        block(step, 'budget', '已达到本轮请求上限。')
        return
      }
      const { messages, parse, receive, native } = assign(step)
      step.startedAt = Date.now()
      step.status = 'running'
      state.attempted++
      await publish()
      await waitForKey(step, signal)
      signal.throwIfAborted()
      // Persist dispatch intent before any bytes can leave. Recovery assumes it may have been sent.
      unconfirmed.add(step)
      step.sent = true
      step.billed = 'unknown'
      state.calls++
      await publish()
      await waitForKey(step, signal)
      const result = await completeChat(gateways.get(step.keyId)!, step.model, messages, signal, {
        native,
        stream: config.stream,
        timeoutMs: config.timeoutMs,
        temperature: config.temperature,
        seed: config.seed,
        onDispatch() {
          assertAvailable(step)
          unconfirmed.delete(step)
        },
        onRequestId(id) {
          if (step.status === 'running') {
            step.requestId = id
            void publish()
          }
        },
        onText(text) {
          if (!receive && step.status === 'running') {
            step.text = text
            void publish()
          }
        }
      })
      if (signal.aborted) {
        return
      }
      if (receive && result.text !== undefined) {
        result.text = result.error ? undefined : await receive(result.text, result)
        if (signal.aborted) {
          return
        }
      }
      finishStep(step, result, parse)
    } catch (error) {
      rollbackIntent(step)
      if (signal.aborted) {
        return
      }
      const failure = error instanceof GatewayError ? error : new GatewayError('当前请求失败。')
      if (!step.sent) {
        block(step, failure.code, failure.message)
        return
      }
      step.status = failure.code === 'timeout' || failure.code === 'network' ? 'unknown' : 'failed'
      step.error = failure.message
      step.errorCode =
        state.repository && failure.code === 'http' && [502, 503, 504].includes(failure.status ?? 0)
          ? 'upstream_unavailable'
          : failure.code
      step.requestId ??= failure.requestId
      keys.pause(step.keyId, failure)
    } finally {
      active.delete(step)
      step.finishedAt ??= Date.now()
      await publish()
    }
  }

  async function stage(steps: CjkStep[], assign: (step: CjkStep) => Assignment) {
    const queue = [...steps]
    async function worker() {
      while (!stopped && queue.length) {
        let wait = Infinity
        const index = queue.findIndex((step) => {
          if (ledgerFailed || step.status !== 'queued' || keys.isPaused(step.keyId)) {
            return true
          }
          const ms = keys.remaining(step.keyId)
          wait = Math.min(wait, ms)
          return ms <= 0
        })
        if (index === -1) {
          await delay(wait, undefined, { signal: wake.signal }).catch(() => undefined)
          continue
        }
        const [step] = queue.splice(index, 1)
        if (step.status === 'queued') {
          await dispatch(step, assign)
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(steps.length, config.concurrency) }, worker))
  }

  return {
    stage,
    cancel,
    publish,
    get stopped() {
      return stopped
    },
    get ledgerFailed() {
      return ledgerFailed
    }
  }
}

function createKeySchedule(maxWait: number, wakeWorkers: () => void) {
  const paused = new Map<string, GatewayError>()
  const cooldowns = new Map<string, { until: number; used: number }>()

  function remaining(keyId: string) {
    return (cooldowns.get(keyId)?.until ?? 0) - Date.now()
  }

  function pause(keyId: string, error: GatewayError) {
    if (error.status === 401 || error.status === 403) {
      paused.set(keyId, error)
      wakeWorkers()
    } else if (error.status === 429 && !paused.has(keyId)) {
      const previous = cooldowns.get(keyId)
      const now = Date.now()
      const until = Math.max(now, previous?.until ?? 0)
      const next = now + (error.retryAfterMs ?? 0)
      const used = (previous?.used ?? 0) + Math.max(0, next - until)
      if (error.retryAfterMs === undefined || used > maxWait) {
        paused.set(keyId, error)
        wakeWorkers()
      } else {
        cooldowns.set(keyId, { until: Math.max(until, next), used })
      }
    }
  }

  function check(keyId: string) {
    const error = paused.get(keyId)
    if (error) {
      throw new GatewayError(
        `${error.message} 已暂停此 Key，未发送请求。`,
        undefined,
        undefined,
        error.code
      )
    }
    if (remaining(keyId) > 0) {
      throw new GatewayError(
        '此 Key 正在等待解除限流，未发送请求。',
        undefined,
        undefined,
        'rate_limit'
      )
    }
  }

  return { pause, check, remaining, isPaused: (keyId: string) => paused.has(keyId) }
}

function block(step: CjkStep, code: string, message: string) {
  step.status = 'blocked'
  step.errorCode = code
  step.error = message
  step.finishedAt = Date.now()
}

function finishStep(step: CjkStep, result: ChatResult, parse: Assignment['parse']) {
  Object.assign(step, result)
  if (parse && result.text && !result.error) {
    step.reviews = parse(result.text)
  }
  if (result.error) {
    if (!result.text) {
      delete step.text
    }
    step.status = 'failed'
  } else if (parse && !step.reviews) {
    step.status = 'needs_repair'
    step.errorCode = 'review_format'
    step.error = '互审意见格式不完整或编号不匹配，已保留原始回复。'
  } else {
    step.status = 'completed'
  }
}
