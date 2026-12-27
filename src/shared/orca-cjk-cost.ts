import type { CjkConfig, CjkMember, CjkRun, CjkStep, PriceEntry } from './orca-cjk'

export function cjkPlannedCalls(config: CjkConfig): number {
  if (config.mode === 'single') {
    return 1
  }
  const n = config.members.length
  const per = config.reviewStyle === 'per-draft' ? (config.reviewersPerDraft ?? 1) : 1
  return n + 1 + (config.mode === 'heming' ? n * per : 0)
}

export function cjkCost(price: PriceEntry, input: number, output: number, cached = 0): number {
  const hit = Math.max(0, Math.min(input, cached))
  return (
    ((input - hit) * price.inputPerMillion +
      hit * (price.cachedInputPerMillion ?? price.inputPerMillion) +
      output * price.outputPerMillion) /
    1_000_000
  )
}

function tokenEstimate(text: string): number {
  const ascii = text.replace(/\P{ASCII}/gu, '').length
  return Math.ceil(ascii / 3 + (text.length - ascii) * 1.2)
}

function sumCosts(items: { currency?: string; costEstimate?: number }[]) {
  const currency = items[0]?.currency
  if (!currency || items.some((s) => s.currency !== currency || s.costEstimate === undefined)) {
    return {}
  }
  return { currency, costEstimate: items.reduce((sum, s) => sum + (s.costEstimate ?? 0), 0) }
}

type PlannedStep = Pick<
  CjkStep,
  'id' | 'stage' | 'keyId' | 'model' | 'currency' | 'costEstimate'
> & {
  input: number
  output: number
}

export function estimateCjk(config: CjkConfig, prompt: string, prices: PriceEntry[]) {
  const steps: PlannedStep[] = []
  const authors = config.mode === 'single' ? config.members.slice(0, 1) : config.members
  const sizes = new Map(config.skills.map((s) => [s.id, tokenEstimate(s.name + s.content)]))
  const task = tokenEstimate(prompt)
  const draftSize = 1200
  const reviewSize = 500
  function append(
    member: CjkMember,
    stage: CjkStep['stage'],
    extra: number,
    output: number,
    reviewIndex = 0
  ) {
    const keyId = member.keyId ?? 'default'
    const model = member.model.trim()
    const price = prices.find((p) => p.model === model && p.keyId === keyId)
    const input =
      task +
      80 +
      tokenEstimate(member.role) +
      member.skillIds.reduce((sum, id) => sum + (sizes.get(id) ?? 0), 0) +
      extra
    steps.push({
      id: `${member.id}:${stage}:${reviewIndex}`,
      keyId,
      model,
      stage,
      input,
      output,
      currency: price?.currency,
      costEstimate: price ? cjkCost(price, input, output) : undefined
    })
  }
  for (const author of authors) {
    append(author, 'draft', 0, draftSize)
  }
  const perDraft = config.reviewStyle === 'per-draft'
  if (config.mode === 'heming') {
    const targets = perDraft ? 1 : Math.max(0, authors.length - 1)
    const count = perDraft ? Math.min(authors.length - 1, config.reviewersPerDraft ?? 1) : 1
    for (const author of authors) {
      for (let i = 0; i < count; i++) {
        append(author, 'review', 300 + draftSize * targets, reviewSize * targets, i)
      }
    }
  }
  if (config.mode !== 'single') {
    append(config.editor, 'final', 220 + steps.reduce((sum, s) => sum + s.output, 0), draftSize)
  }
  return {
    steps,
    calls: steps.length,
    input: steps.reduce((n, s) => n + s.input, 0),
    output: steps.reduce((n, s) => n + s.output, 0),
    ...sumCosts(steps)
  }
}

export function priceCjkRun(run: CjkRun, prices: PriceEntry[]): CjkRun {
  const steps = run.steps.map((s) => {
    if (s.reused) {
      return s
    }
    const price = prices.find((p) => p.keyId === s.keyId && p.model === s.model)
    if (!price) {
      return s
    }
    const usage = s.usage
    if (!s.sent || usage?.input === undefined || usage.output === undefined) {
      return { ...s, price }
    }
    return {
      ...s,
      price,
      currency: price.currency,
      costEstimate: cjkCost(price, usage.input, usage.output, usage.cached)
    }
  })
  return { ...run, steps, ...sumCosts(steps.filter((s) => s.sent && !s.reused)) }
}
