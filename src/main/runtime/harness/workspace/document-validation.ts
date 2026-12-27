import { containsSecretLike } from '#shared/crash-reporting/crash-report-redaction'

export const DOCUMENT_BYTES = 256 * 1024
const DEVICE = /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com\d|lpt\d)\s*\./i
const SENSITIVE_NAME =
  /(?:^|[^a-z0-9])(?:auth|credentials?|(?:client[ _-]?)?secrets?|passwords?|passwd|(?:access[ _-]?|refresh[ _-]?)?tokens?|api[ _-]?keys?|private[ _-]?keys?|id_(?:rsa|ed25519|dsa|ecdsa)|keychain|env)(?:[^a-z0-9]|$)|密码|凭据|密钥|令牌/i
export const CREDENTIAL =
  /\b(?:sk-[\w-]{12,}|bearer\s+[\w.+/=-]+)|(?:authorization|password|passwd|token|secret|(?:api|private|access|account)[ _-]?key|密码|密钥|令牌)["']?\s*[:=：]\s*\S/i
const CREDENTIAL_COLUMN =
  /(?:^\uFEFF?|,)[ \t]*"?(?:authorization|password|passwd|(?:(?:access|refresh)[ _-]?)?token|(?:client[ _-]?)?secret|(?:api|private|access|account)[ _-]?key|密码|密钥|令牌)"?[ \t]*(?:,|\r|\n|$)/i

export class DocumentError extends Error {}

function rejectCredentials(text: string, csv = false): void {
  if (CREDENTIAL.test(text) || (csv && CREDENTIAL_COLUMN.test(text))) {
    throw new DocumentError('请移除文档中的凭据。')
  }
  // Bound URL pattern backtracking on long lines, with overlap for tokens at chunk boundaries.
  for (let start = 0; start < text.length; start += 1024) {
    if (containsSecretLike(text.slice(start, start + 1280))) {
      throw new DocumentError('请移除文档中的凭据。')
    }
  }
}

export function validateName(name: string): void {
  if (typeof name !== 'string' || !name.isWellFormed() || Buffer.byteLength(name) > 255) {
    throw new DocumentError('请使用有效的文档名称。')
  }
  const normalized = name.normalize('NFKC')
  if (
    !/\.(?:md|txt|csv|json)$/i.test(name) ||
    normalized.trim() !== normalized ||
    normalized.startsWith('.') ||
    normalized.includes('..') ||
    /[<>:"/\\|?*\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(normalized) ||
    DEVICE.test(normalized)
  ) {
    throw new DocumentError('请使用普通的 .md、.txt、.csv 或 .json 文件名，不含路径。')
  }
  if (SENSITIVE_NAME.test(normalized)) {
    throw new DocumentError('请勿使用凭据文件。')
  }
  rejectCredentials(normalized)
}

export function validateText(name: string, content: string): void {
  if (typeof content !== 'string' || !content.isWellFormed() || /[^\P{Cc}\t\n\r]/u.test(content)) {
    throw new DocumentError('请使用 UTF-8 纯文本文档。')
  }
  const text = /\.json$/i.test(name)
    ? content.replace(/\\u([\da-f]{4})/gi, (_, hex: string) =>
        String.fromCharCode(Number.parseInt(hex, 16))
      )
    : content
  rejectCredentials(text, /\.csv$/i.test(name))
}

export function* csvRows(text: string): Generator<string[]> {
  const field = /(?:"(?:[^"]|"")*"|[^",\r\n]*)(,|\r\n?|\n|$)/y
  field.lastIndex = text.startsWith('\uFEFF') ? 1 : 0
  let width: number | undefined
  let row: string[] = []
  do {
    const match = field.exec(text)
    if (!match) {
      throw new DocumentError('CSV 引号或分隔符不正确。')
    }
    const fieldText = match[0].slice(0, match[0].length - match[1].length)
    row.push(fieldText.startsWith('"') ? fieldText.slice(1, -1).replaceAll('""', '"') : fieldText)
    if (match[1] !== ',') {
      width ??= row.length
      if (row.length !== width) {
        throw new DocumentError('CSV 各行的列数必须一致。')
      }
      yield row
      row = []
    }
  } while (row.length || field.lastIndex < text.length)
}

export function validateOutput(name: string, content: string): void {
  validateName(name)
  if (typeof content !== 'string' || !content.trim()) {
    throw new DocumentError('输出文档不能为空。')
  }
  if (Buffer.byteLength(content) > DOCUMENT_BYTES) {
    throw new DocumentError('单个输出文档不能超过 256 KiB。')
  }
  validateText(name, content)
  if (/\.json$/i.test(name)) {
    try {
      JSON.parse(content)
    } catch {
      throw new DocumentError('输出的 JSON 格式不正确。')
    }
  }
  if (/\.csv$/i.test(name)) {
    for (const _row of csvRows(content)) {
      // Consume every record so malformed quoting or inconsistent widths fail before saving.
    }
  }
}
