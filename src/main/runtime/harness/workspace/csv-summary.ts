import { csvRows } from './document-validation'

type Sum = { total: bigint; places: number; count: number }

function add(sum: Sum, cell: string): boolean {
  if (!cell) {
    return true
  }
  const match = /^(-?)(0|[1-9]\d{0,23})(?:\.(\d{1,8}))?$/.exec(cell)
  if (!match) {
    return false
  }
  const fraction = match[3] ?? ''
  const scale = Math.max(fraction.length, sum.places)
  const value = BigInt(match[1] + match[2] + fraction)
  sum.total =
    sum.total * 10n ** BigInt(scale - sum.places) + value * 10n ** BigInt(scale - fraction.length)
  sum.places = scale
  sum.count++
  return true
}

function format({ total, places }: Sum) {
  const sign = total < 0n ? '-' : ''
  const digits = (total < 0n ? -total : total).toString().padStart(places + 1, '0')
  return sign + (places ? `${digits.slice(0, -places)}.${digits.slice(-places)}` : digits)
}

function categoryCounts(content: string, names: string[], indices: number[]): string {
  if (!indices.length) {
    return ''
  }
  const rows = csvRows(content)
  rows.next()
  const groups = new Map<string, number>()
  for (const row of rows) {
    const key = indices.map((i) => row[i]).join(' / ')
    groups.set(key, (groups.get(key) ?? 0) + 1)
    if (groups.size > 12) {
      return ''
    }
  }
  const labels = indices.map((i) => names[i]).join(' × ')
  const counts = Array.from(groups, ([key, count]) => `${key}=${count}`)
  return `分类计数 · ${labels} · ${counts.join('，')}`
}

export function summarizeCsv(content: string): string {
  const rows = csvRows(content)
  const first = rows.next()
  if (first.done) {
    return ''
  }
  const header = first.value
  const sums = header
    .slice(0, 16)
    .map((name): Sum | undefined =>
      name.length > 0 && name.length <= 40 && !/[\r\n]/.test(name)
        ? { total: 0n, places: 0, count: 0 }
        : undefined
    )
  const categories = new Map<number, Set<string>>()
  for (const [i, sum] of sums.entries()) {
    if (sum) {
      categories.set(i, new Set())
    }
  }
  const ids = new Set<string>()
  let blanks = 0
  let count = 0
  for (const row of rows) {
    count++
    if (row[0]) {
      ids.add(row[0])
    } else {
      blanks++
    }
    for (const [i, values] of categories) {
      if (!/^[\p{L}_][\p{L}\d_-]{0,19}$/u.test(row[i]) || values.add(row[i]).size > 8) {
        categories.delete(i)
      }
    }
    for (const [i, sum] of sums.entries()) {
      if (sum && !add(sum, row[i])) {
        sums[i] = undefined
      }
    }
  }
  const totals = sums.flatMap((sum, i) =>
    sum?.count
      ? [`${header[i]}=${format(sum)}${sum.count === count ? '' : `（非空 ${sum.count} 行）`}`]
      : []
  )
  const indices = [...categories]
    .filter(([, values]) => values.size > 1 && values.size < count)
    .slice(0, 2)
    .map(([i]) => i)
  return [
    `按首行为表头，数据 ${count} 行，首列非空去重 ${ids.size} 项，空白 ${blanks} 行`,
    totals.length ? `数值列合计 · ${totals.join('，')}` : '',
    categoryCounts(content, header, indices)
  ]
    .filter(Boolean)
    .join('\n')
}
