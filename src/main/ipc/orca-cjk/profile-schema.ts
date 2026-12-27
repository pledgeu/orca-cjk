import { z } from 'zod'
import type { CjkConfig } from '#shared/orca-cjk'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { digestSkill, validSkillLength } from '../../runtime/harness/skills/digest'

const id = lazyZodSchema(() => z.string().trim().min(1).max(128))
const name = lazyZodSchema(() => z.string().trim().min(1).max(60))
const member = lazyZodSchema(() =>
  z.object({
    id,
    keyId: id.optional(),
    role: z.string().max(2000),
    model: z.string().trim().max(256),
    skillIds: z.array(id).max(50)
  })
)
const skill = lazyZodSchema(() =>
  z
    .object({
      id,
      name: z.string().trim().min(1).max(100),
      content: z.string().min(1).refine(validSkillLength),
      updatedAt: z.number().optional(),
      source: z.enum(['personal', 'project', 'paste']).optional(),
      description: z.string().max(32_000).optional()
    })
    .transform((value) => ({ ...value, digest: digestSkill(value.content) }))
)
const config = lazyZodSchema(() =>
  z.object({
    mode: z.enum(['single', 'team', 'heming']),
    members: z.array(member).min(1).max(12),
    editor: member,
    skills: z.array(skill).max(50),
    concurrency: z.number().int().min(1).max(12),
    maxCalls: z.number().int().min(1).max(145),
    requiredMembers: z.array(id).max(12).optional(),
    reviewStyle: z.enum(['batch', 'per-draft']).optional(),
    reviewersPerDraft: z.number().int().min(1).max(11).optional(),
    stream: z.boolean().optional(),
    timeoutMs: z.number().int().min(1000).max(1_800_000).optional(),
    maxWaitMs: z.number().int().min(0).max(300_000).optional(),
    temperature: z.number().min(0).max(2).optional(),
    seed: z.int32().optional(),
    saveBodies: z.boolean().optional(),
    sensitivity: z.enum(['public', 'personal', 'sensitive']).optional()
  })
)
const connection = lazyZodSchema(() =>
  z.object({
    baseUrl: z.string().trim().min(1).max(2048),
    apiKey: z.string().trim().min(1).max(8192)
  })
)
export const savedConnection = lazyZodSchema(() =>
  connection.extend({ id, revision: z.string().optional() })
)
export const connectionInput = lazyZodSchema(() => z.object({ connection, id, name }))
const model = lazyZodSchema(() =>
  z.object({
    id: z.string().min(1).max(256),
    seenAt: z.number(),
    capabilities: z
      .object({
        usage: z.boolean().optional(),
        finishReason: z.string().max(256).optional(),
        stream: z.boolean().optional()
      })
      .optional()
  })
)
export const persisted = lazyZodSchema(() => {
  const legacyKey = z.object({ id, name, sealed: z.string().min(1) })
  const v1 = z.object({
    version: z.literal(1),
    baseUrl: z.string().max(2048),
    config: config.optional(),
    keys: z.array(legacyKey).max(12)
  })
  const v2 = v1.extend({
    version: z.literal(2),
    keys: z
      .array(
        legacyKey.extend({
          baseUrl: connection.shape.baseUrl,
          revision: z.string().uuid(),
          models: z.array(model).optional(),
          fetchedAt: z.number().optional()
        })
      )
      .max(12)
  })
  return z.discriminatedUnion('version', [v1, v2])
})

export function parseConfig(input: unknown): CjkConfig {
  const result = config.safeParse(input)
  if (!result.success) {
    throw new Error('请检查成员、模型、Skill 内容与调用上限。')
  }
  if (/\bsk-[A-Za-z0-9_-]{24,}/.test(JSON.stringify(result.data))) {
    throw new Error('配置中包含疑似 API Key，请移除后再保存。')
  }
  return result.data.sensitivity === 'sensitive'
    ? { ...result.data, saveBodies: false }
    : result.data
}
