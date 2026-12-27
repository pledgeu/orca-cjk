export function normalizeSkill(text: string): string {
  const lf = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  let end = lf.length
  while (end > 0 && lf[end - 1] === '\n') {
    end--
  }
  return `${lf.slice(0, end)}\n`
}
