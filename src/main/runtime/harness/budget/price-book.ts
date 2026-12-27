import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { isFileMissing } from '#shared/errors/errno-code'
import type { PriceEntry } from '#shared/orca-cjk'
import { durableWriteTempPath, writeFileDurable } from '../../../filesystem/durable-file-write'

const priceSchema = lazyZodSchema(() => {
  const rate = z.number().finite().nonnegative().max(1e12)
  return z.object({
    keyId: z.string().min(1).max(128),
    model: z.string().trim().min(1).max(256),
    currency: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{3}$/),
    inputPerMillion: rate,
    outputPerMillion: rate,
    cachedInputPerMillion: rate.optional(),
    updatedAt: z.number().int().nonnegative().optional()
  })
})

export function validatePrices(input: unknown): PriceEntry[] {
  const parsed = z.array(priceSchema).max(4096).safeParse(input)
  if (!parsed.success || /\bsk-[\w-]{16,}/.test(JSON.stringify(parsed.data))) {
    throw new Error('费率需要模型、三位币种代码及非负单价。')
  }
  return parsed.data
}

export class PriceBook {
  private readonly file: string
  constructor(directory: string) {
    this.file = join(directory, 'orca-cjk-prices.json')
  }
  async list(): Promise<PriceEntry[]> {
    try {
      return validatePrices(JSON.parse(await readFile(this.file, 'utf8')))
    } catch (error) {
      if (isFileMissing(error)) {
        return []
      }
      throw new Error('费率文件无法读取，未覆盖已有数据。')
    }
  }
  async update(keyId: string, model?: string, entry?: PriceEntry): Promise<void> {
    const current = await this.list()
    const prices = current.filter(
      (p) => p.keyId !== keyId || (model !== undefined && p.model !== model)
    )
    if (!entry && prices.length === current.length) {
      return
    }
    if (entry) {
      prices.push({ ...entry, updatedAt: Date.now() })
    }
    await writeFileDurable(
      durableWriteTempPath(this.file),
      this.file,
      JSON.stringify(validatePrices(prices)),
      0o600
    )
  }
}
