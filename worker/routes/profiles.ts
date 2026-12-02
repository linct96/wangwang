import { Hono } from 'hono'
import { and, count, desc, eq } from 'drizzle-orm'
import { z } from 'zod'
import { body, fail, ok } from '../http'
import { profiles } from '../db'
import type { TemplateId } from '../db'
import { createJob, db, selectDraftProfileNodes } from '../tasks'
import { subscriptionToken, subscriptionTokenHash } from '../security'
import { resolveTemplate } from '../templates/resolver'
import { renderMihomoConfig } from '../templates/renderer'
import { templateIncludeAllFlags } from '../templates/validator'
import {
  readProfileSlotBindings,
  replaceProfileSlotBindings,
  validateProfileNodeBinding,
  validateProfileSlotBindings,
} from '../profile-slot-bindings'
import { EMPTY_PROFILE_NODE_BINDING, readProfileNodeBinding, replaceProfileNodeBinding } from '../profile-node-binding'
import {
  readProfileSubscriptionSources,
  replaceProfileSubscriptionSources,
  resolveProfileProxyProviders,
} from '../profile-proxy-providers'
import { normalizeTagInputs } from '../tag-model'
import { profileTagViews, replaceProfileTagFilters } from '../tag-store'

const templateIdSchema = z.string().regex(/^[A-Za-z0-9_-]{12}$/, '请选择自定义模板，内置模板需先复制后使用')
const regexSchema = z.preprocess(
  (value) => (typeof value === 'string' ? value.trim() || null : value),
  z.string().max(200).nullable(),
)
const nodeBindingSchema = z.discriminatedUnion('mode', [
  z
    .object({
      mode: z.literal('source'),
      sourceIds: z.array(z.string().min(1)).max(20),
      includeRegex: regexSchema,
      excludeRegex: regexSchema,
    })
    .strict(),
  z
    .object({
      mode: z.literal('node'),
      nodeIds: z.array(z.string().min(1)).min(1).max(1000),
    })
    .strict(),
  z
    .object({
      mode: z.literal('tag'),
      tags: z.array(z.string().trim().min(1).max(24)).min(1).max(20),
      includeRegex: regexSchema.default(null),
      excludeRegex: regexSchema.default(null),
    })
    .strict(),
])
const slotBindingsSchema = z
  .array(
    z.discriminatedUnion('mode', [
      z
        .object({
          slotKey: z.string().min(1),
          mode: z.literal('source'),
          sourceIds: z.array(z.string().min(1)).min(1).max(20),
          includeRegex: regexSchema,
          excludeRegex: regexSchema,
        })
        .strict(),
      z
        .object({
          slotKey: z.string().min(1),
          mode: z.literal('node'),
          nodeIds: z.array(z.string().min(1)).min(1).max(1000),
        })
        .strict(),
      z
        .object({
          slotKey: z.string().min(1),
          mode: z.literal('tag'),
          tags: z.array(z.string().trim().min(1).max(24)).min(1).max(20),
          includeRegex: regexSchema.default(null),
          excludeRegex: regexSchema.default(null),
        })
        .strict(),
    ]),
  )
  .max(20)

export const profileSchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    enabled: z.boolean().default(true),
    nodeBinding: nodeBindingSchema.optional(),
    subscriptionSourceIds: z.array(z.string().min(1)).max(20).default([]),
    slotBindings: slotBindingsSchema,
    tags: z.array(z.string().trim().min(1).max(24)).max(20).default([]),
    templateId: templateIdSchema,
  })
  .strict()

export const profileUpdateSchema = profileSchema
  .partial()
  .extend({
    templateId: templateIdSchema.optional(),
    enabled: z.boolean().optional(),
    tags: profileSchema.shape.tags.removeDefault().optional(),
    subscriptionSourceIds: profileSchema.shape.subscriptionSourceIds.removeDefault().optional(),
  })
  .strict()

export async function profileView(
  env: Env,
  profile: typeof profiles.$inferSelect,
  origin: string,
  includeYaml = false,
) {
  const slots = (await resolveTemplate(env, profile.templateId))?.sourceSlots || []
  const [nodeBinding, subscriptionSourceIds, bindings, tags] = await Promise.all([
    readProfileNodeBinding(env, profile.id),
    readProfileSubscriptionSources(env, profile.id),
    readProfileSlotBindings(env, profile.id),
    profileTagViews(env, profile.id),
  ])
  const bySlot = new Map(bindings.map((binding) => [binding.slotKey, binding]))
  const token = await subscriptionToken(env.SUBSCRIPTION_TOKEN_SECRET, profile.id, profile.tokenVersion)
  return {
    ...profile,
    subscriptionTokenHash: undefined,
    tags: tags.map(({ name }) => name),
    compiledYaml: includeYaml ? profile.compiledYaml : undefined,
    nodeBinding,
    subscriptionSourceIds,
    slotBindings: slots.flatMap(({ key }) => {
      const binding = bySlot.get(key)
      return binding ? [binding] : []
    }),
    subscriptionUrl: `${origin}/s/${token}/config.yaml`,
  }
}

export const profilesRouter = new Hono<{ Bindings: Env }>()

profilesRouter.get('/', async (c) => {
  const rows = await db(c.env).select().from(profiles).orderBy(desc(profiles.createdAt))
  // pi-lens-ignore: unchecked-throwing-call -- Hono 的请求 URL 已由运行时解析。
  return ok(c, await Promise.all(rows.map((profile) => profileView(c.env, profile, new URL(c.req.url).origin))))
})

profilesRouter.post('/reindex-tokens', async (c) => {
  const rows = await db(c.env)
    .select({
      id: profiles.id,
      tokenVersion: profiles.tokenVersion,
      subscriptionTokenHash: profiles.subscriptionTokenHash,
    })
    .from(profiles)
  await Promise.all(
    // pi-lens-ignore: array-callback-return -- Promise.all 等待写入完成，无需返回业务值。
    rows.map(async (profile) => {
      const token = await subscriptionToken(c.env.SUBSCRIPTION_TOKEN_SECRET, profile.id, profile.tokenVersion)
      const hash = await subscriptionTokenHash(token)
      if (profile.subscriptionTokenHash === hash) return
      // 更换密钥后显式重建索引；不能覆盖并发轮换后的版本。
      await db(c.env)
        .update(profiles)
        .set({ subscriptionTokenHash: hash })
        .where(and(eq(profiles.id, profile.id), eq(profiles.tokenVersion, profile.tokenVersion)))
    }),
  )
  return ok(c, { count: rows.length })
})

profilesRouter.post('/', async (c) => {
  const input = await body(c, profileSchema)
  const database = db(c.env)
  const [{ value }] = await database.select({ value: count() }).from(profiles)
  if (Number(value) >= 20) return fail(c, 409, 'PROFILE_LIMIT', '配置数量已达到 20 个')
  const template = await resolveTemplate(c.env, input.templateId)
  if (!template) return fail(c, 404, 'TEMPLATE_NOT_FOUND', '订阅模板不存在')
  const slots = template.sourceSlots

  const { includesAllProxies, includesAllProviders } = templateIncludeAllFlags(template)
  const subscriptionSourceIds = includesAllProviders ? [...new Set(input.subscriptionSourceIds)] : []
  let nodeBinding
  let bindings
  try {
    ;[nodeBinding, bindings] = await Promise.all([
      includesAllProxies
        ? validateProfileNodeBinding(
            c.env,
            input.nodeBinding ?? EMPTY_PROFILE_NODE_BINDING,
            subscriptionSourceIds.length > 0 || slots.some(({ type }) => type === 'subscription'),
          )
        : EMPTY_PROFILE_NODE_BINDING,
      validateProfileSlotBindings(c.env, slots, input.slotBindings, subscriptionSourceIds),
    ])
  } catch (error) {
    return fail(c, 400, 'PROFILE_BINDINGS_INVALID', error instanceof Error ? error.message : '节点绑定无效')
  }

  const now = new Date()
  const id = crypto.randomUUID()
  const profile = {
    id,
    name: input.name,
    enabled: input.enabled,
    templateId: input.templateId as TemplateId,
    tokenVersion: 1,
    subscriptionTokenHash: await subscriptionTokenHash(await subscriptionToken(c.env.SUBSCRIPTION_TOKEN_SECRET, id, 1)),
    createdAt: now,
    updatedAt: now,
  }
  await database.insert(profiles).values(profile)
  await Promise.all([
    replaceProfileNodeBinding(c.env, profile.id, nodeBinding),
    replaceProfileSubscriptionSources(c.env, profile.id, subscriptionSourceIds),
    replaceProfileSlotBindings(c.env, profile.id, bindings),
    replaceProfileTagFilters(c.env, profile.id, normalizeTagInputs(input.tags, 20)),
  ])
  const job = await createJob(c.env, 'compile_profile', profile.id)
  const stored = await database.select().from(profiles).where(eq(profiles.id, profile.id)).get()
  return c.json(
    // pi-lens-ignore: unchecked-throwing-call -- Hono 的请求 URL 已由运行时解析。
    { data: { profile: await profileView(c.env, stored!, new URL(c.req.url).origin, true), jobId: job.id } },
    202,
  )
})

const previewProfileSchema = z.object({
  templateId: templateIdSchema,
  nodeBinding: profileSchema.shape.nodeBinding,
  subscriptionSourceIds: profileSchema.shape.subscriptionSourceIds,
  slotBindings: slotBindingsSchema.default([]),
  tags: z.array(z.string().trim().min(1).max(24)).max(20).default([]),
})

profilesRouter.post('/preview', async (c) => {
  const input = await body(c, previewProfileSchema)
  const template = await resolveTemplate(c.env, input.templateId)
  if (!template) return fail(c, 404, 'TEMPLATE_NOT_FOUND', '订阅模板不存在')

  const slotNames = new Map(template.sourceSlots.map(({ key, name }) => [key, name]))
  try {
    const { includesAllProxies, includesAllProviders } = templateIncludeAllFlags(template)
    const subscriptionSourceIds = includesAllProviders ? input.subscriptionSourceIds : []
    const bindings = await validateProfileSlotBindings(
      c.env,
      template.sourceSlots,
      input.slotBindings,
      subscriptionSourceIds,
    )
    const proxyProviders = await resolveProfileProxyProviders(
      c.env,
      template.sourceSlots,
      bindings,
      subscriptionSourceIds,
    )
    const providerSlotKeys = new Set(
      template.sourceSlots.filter(({ type }) => type === 'subscription').map(({ key }) => key),
    )
    const { globalNodes, slotNodes } = await selectDraftProfileNodes(
      c.env,
      { ...input, nodeBinding: includesAllProxies ? input.nodeBinding : undefined },
      slotNames,
      providerSlotKeys,
    )
    const uniquePhysicalCount = new Set([...globalNodes, ...slotNodes].map((n) => n.physicalNodeId)).size
    const yaml = renderMihomoConfig({ globalNodes, slotNodes, template, proxyProviders })
    return ok(c, { yaml, error: null, nodeCount: uniquePhysicalCount })
  } catch (error) {
    return ok(c, { yaml: '', error: error instanceof Error ? error.message : '生成配置预览失败', nodeCount: 0 })
  }
})

profilesRouter.get('/:id', async (c) => {
  const profile = await db(c.env)
    .select()
    .from(profiles)
    .where(eq(profiles.id, c.req.param('id')))
    .get()
  if (!profile) return fail(c, 404, 'PROFILE_NOT_FOUND', '配置不存在')
  // pi-lens-ignore: unchecked-throwing-call -- Hono 的请求 URL 已由运行时解析。
  return ok(c, await profileView(c.env, profile, new URL(c.req.url).origin, true))
})

profilesRouter.patch('/:id', async (c) => {
  const input = await body(c, profileUpdateSchema)
  const id = c.req.param('id')
  const database = db(c.env)
  const current = await database.select().from(profiles).where(eq(profiles.id, id)).get()
  if (!current) return fail(c, 404, 'PROFILE_NOT_FOUND', '配置不存在')
  if (input.templateId && input.templateId !== current.templateId && !input.slotBindings)
    return fail(c, 400, 'PROFILE_SLOT_BINDINGS_INVALID', '切换模板时必须重新绑定动态节点槽')

  const template = await resolveTemplate(c.env, input.templateId || current.templateId)
  if (!template) return fail(c, 404, 'TEMPLATE_NOT_FOUND', '订阅模板不存在')
  const slots = template.sourceSlots
  const { includesAllProxies, includesAllProviders } = templateIncludeAllFlags(template)
  const subscriptionSourceIds =
    includesAllProviders && input.subscriptionSourceIds !== undefined
      ? [...new Set(input.subscriptionSourceIds)]
      : undefined
  const nextSubscriptionSourceIds = includesAllProviders
    ? (subscriptionSourceIds ?? (await readProfileSubscriptionSources(c.env, id)))
    : []
  let nodeBinding
  if (input.nodeBinding || input.templateId || input.slotBindings || subscriptionSourceIds) {
    try {
      if (includesAllProxies) {
        nodeBinding = await validateProfileNodeBinding(
          c.env,
          input.nodeBinding ?? (await readProfileNodeBinding(c.env, id)),
          nextSubscriptionSourceIds.length > 0 || slots.some(({ type }) => type === 'subscription'),
        )
      }
    } catch (error) {
      return fail(c, 400, 'PROFILE_NODE_BINDING_INVALID', error instanceof Error ? error.message : '节点选择无效')
    }
  }

  let bindings
  if (input.slotBindings || subscriptionSourceIds) {
    try {
      bindings = await validateProfileSlotBindings(
        c.env,
        slots,
        input.slotBindings || (await readProfileSlotBindings(c.env, id)),
        nextSubscriptionSourceIds,
      )
    } catch (error) {
      return fail(c, 400, 'PROFILE_SLOT_BINDINGS_INVALID', error instanceof Error ? error.message : '槽位绑定无效')
    }
  }

  await database
    .update(profiles)
    .set({
      name: input.name,
      enabled: input.enabled,
      templateId: input.templateId as TemplateId | undefined,
      updatedAt: new Date(),
    })
    .where(eq(profiles.id, id))
  await Promise.all([
    nodeBinding ? replaceProfileNodeBinding(c.env, id, nodeBinding) : Promise.resolve(),
    subscriptionSourceIds ? replaceProfileSubscriptionSources(c.env, id, subscriptionSourceIds) : Promise.resolve(),
    bindings ? replaceProfileSlotBindings(c.env, id, bindings) : Promise.resolve(),
    input.tags === undefined
      ? Promise.resolve()
      : replaceProfileTagFilters(c.env, id, normalizeTagInputs(input.tags, 20)),
  ])
  const job = await createJob(c.env, 'compile_profile', id)
  const updated = await database.select().from(profiles).where(eq(profiles.id, id)).get()
  return c.json(
    // pi-lens-ignore: unchecked-throwing-call -- Hono 的请求 URL 已由运行时解析。
    { data: { profile: await profileView(c.env, updated!, new URL(c.req.url).origin, true), jobId: job.id } },
    202,
  )
})

profilesRouter.delete('/:id', async (c) => {
  const id = c.req.param('id')
  const result = await db(c.env).delete(profiles).where(eq(profiles.id, id)).returning({ id: profiles.id })
  if (!result.length) return fail(c, 404, 'PROFILE_NOT_FOUND', '配置不存在')
  return ok(c, { id })
})

profilesRouter.post('/:id/compile', async (c) => {
  const current = await db(c.env)
    .select({ id: profiles.id })
    .from(profiles)
    .where(eq(profiles.id, c.req.param('id')))
    .get()
  if (!current) return fail(c, 404, 'PROFILE_NOT_FOUND', '配置不存在')
  const job = await createJob(c.env, 'compile_profile', current.id)
  return c.json({ data: { jobId: job.id } }, 202)
})

profilesRouter.post('/:id/rotate-token', async (c) => {
  const id = c.req.param('id')
  const current = await db(c.env).select().from(profiles).where(eq(profiles.id, id)).get()
  if (!current) return fail(c, 404, 'PROFILE_NOT_FOUND', '配置不存在')
  const tokenVersion = current.tokenVersion + 1
  const token = await subscriptionToken(c.env.SUBSCRIPTION_TOKEN_SECRET, id, tokenVersion)
  const updated = await db(c.env)
    .update(profiles)
    .set({ tokenVersion, subscriptionTokenHash: await subscriptionTokenHash(token), updatedAt: new Date() })
    .where(and(eq(profiles.id, id), eq(profiles.tokenVersion, current.tokenVersion)))
    .returning({ id: profiles.id })
  if (!updated.length) return fail(c, 409, 'PROFILE_TOKEN_CONFLICT', '配置已变更，请重试')
  // pi-lens-ignore: unchecked-throwing-call -- Hono 的请求 URL 已由运行时解析。
  return ok(c, { subscriptionUrl: `${new URL(c.req.url).origin}/s/${token}/config.yaml` })
})
