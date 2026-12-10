import { Hono } from 'hono'
import { z } from 'zod'
import { body, fail, ok } from '../http'
import { normalizeTagName } from '../tag-model'
import {
  affectedProfileIdsForTag,
  deleteTagIfNotRequired,
  listTags,
  listTagsWithUsage,
  tagRequiredByProfile,
} from '../tag-store'
import { enqueueProfileIds } from '../tasks'

const tagNameSchema = z.object({
  name: z.string().trim().min(1, '标签不能为空').max(24, '单个标签不能超过 24 个字符'),
})

export const tagsRouter = new Hono<{ Bindings: Env }>()

tagsRouter.get('/', async (c) => {
  if (c.req.query('includeUsage') === '1') return ok(c, await listTagsWithUsage(c.env))
  return ok(c, await listTags(c.env))
})

tagsRouter.post('/', async (c) => {
  const input = await body(c, tagNameSchema)
  const normalized = normalizeTagName(input.name)
  const existing = await c.env.DB.prepare('SELECT id FROM tags WHERE normalized_name = ?')
    .bind(normalized)
    .first<{ id: string }>()
  if (existing) return fail(c, 409, 'TAG_EXISTS', '标签已存在')

  const id = `tag_${crypto.randomUUID()}`
  const now = Date.now()
  const inserted = await c.env.DB.prepare(
    'INSERT OR IGNORE INTO tags (id, name, normalized_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
  )
    .bind(id, input.name, normalized, now, now)
    .run()
  if (!inserted.meta.changes) return fail(c, 409, 'TAG_EXISTS', '标签已存在')

  return c.json(
    {
      data: {
        id,
        name: input.name,
        nodeCount: 0,
        sourceCount: 0,
        profileCount: 0,
        canDelete: true,
      },
    },
    201,
  )
})

tagsRouter.patch('/:id', async (c) => {
  const id = c.req.param('id')
  const input = await body(c, tagNameSchema)
  const current = await c.env.DB.prepare('SELECT id, name, normalized_name AS normalizedName FROM tags WHERE id = ?')
    .bind(id)
    .first<{ id: string; name: string; normalizedName: string }>()
  if (!current) return fail(c, 404, 'TAG_NOT_FOUND', '标签不存在')

  const normalized = normalizeTagName(input.name)
  const conflict = await c.env.DB.prepare('SELECT id FROM tags WHERE normalized_name = ? AND id != ?')
    .bind(normalized, id)
    .first<{ id: string }>()
  if (conflict) return fail(c, 409, 'TAG_EXISTS', '标签已存在')

  try {
    await c.env.DB.prepare('UPDATE tags SET name = ?, normalized_name = ?, updated_at = ? WHERE id = ?')
      .bind(input.name, normalized, Date.now(), id)
      .run()
  } catch (error) {
    if (error instanceof Error && /unique/i.test(error.message)) return fail(c, 409, 'TAG_EXISTS', '标签已存在')
    throw error
  }
  return ok(c, { id, name: input.name })
})

tagsRouter.delete('/:id', async (c) => {
  const id = c.req.param('id')
  const current = await c.env.DB.prepare('SELECT id FROM tags WHERE id = ?').bind(id).first<{ id: string }>()
  if (!current) return fail(c, 404, 'TAG_NOT_FOUND', '标签不存在')
  if (await tagRequiredByProfile(c.env, id))
    return fail(c, 409, 'TAG_REQUIRED_BY_PROFILE', '该标签是部分配置或槽位的唯一绑定标签，请先调整配置后再删除')

  const affectedProfileIds = await affectedProfileIdsForTag(c.env, id)
  const deleted = await deleteTagIfNotRequired(c.env, id)
  if (!deleted) {
    const stillExists = await c.env.DB.prepare('SELECT id FROM tags WHERE id = ?').bind(id).first<{ id: string }>()
    if (!stillExists) return fail(c, 404, 'TAG_NOT_FOUND', '标签不存在')
    return fail(c, 409, 'TAG_REQUIRED_BY_PROFILE', '该标签是部分配置或槽位的唯一绑定标签，请先调整配置后再删除')
  }

  await enqueueProfileIds(c.env, affectedProfileIds)
  return ok(c, { id, affectedProfileCount: affectedProfileIds.length })
})
