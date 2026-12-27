import type { CjkStep, ModelInfo } from '#shared/orca-cjk'

export type ModelCache = {
  models?: ModelInfo[]
  fetchedAt?: number
}

export function isFresh(cache: ModelCache): boolean {
  if (!cache.models || !cache.fetchedAt) {
    return false
  }
  const age = Date.now() - cache.fetchedAt
  return age >= 0 && age < 24 * 60 * 60 * 1000
}

export function refreshModels(cache: ModelCache, ids: string[]): Required<ModelCache> {
  const fetchedAt = Date.now()
  const previous = new Map(cache.models?.map((model) => [model.id, model.capabilities]))
  const models = ids.map((id) => ({ id, seenAt: fetchedAt, capabilities: previous.get(id) }))
  return { models, fetchedAt }
}

export function observeModels(
  cache: ModelCache,
  steps: CjkStep[],
  streamRequested = false
): ModelInfo[] {
  const models = new Map(cache.models?.map((model) => [model.id, model]))
  for (const step of steps) {
    const id = step.model
    const previous = models.get(id)
    models.set(id, {
      id,
      seenAt: previous?.seenAt ?? step.finishedAt ?? Date.now(),
      capabilities: {
        usage: step.usage !== undefined,
        finishReason: step.finishReason ?? previous?.capabilities?.finishReason,
        stream: step.streamed || (streamRequested ? false : previous?.capabilities?.stream)
      }
    })
  }
  return [...models.values()]
}
