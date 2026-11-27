import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { ADMIN } from '../../auth/scopes.ts'
import { MEMORY_SOURCES, MemoryError, type MemoryErrorCode } from '../../memory/fact.ts'
import type { FactFilter, FactPatch, MemoryStore } from '../../memory/store.ts'
import { requireScope, type AuthVariables } from '../middleware/auth.ts'

/** The owner adds a fact from the hub: source `owner`, so it starts at 1. */
const AddBody = z.strictObject({
  text: z.string(),
  portal: z.string().optional(),
  sensitivity: z.string().optional(),
  pinned: z.boolean().optional(),
})

const EditBody = z
  .strictObject({
    text: z.string().optional(),
    portal: z.string().optional(),
    sensitivity: z.string().optional(),
  })
  .refine((b) => Object.keys(b).length > 0, 'change at least one of text, portal, sensitivity')

const ForgetAllBody = z.strictObject({ portal: z.string().optional() })

const flag = z.enum(['true', 'false']).transform((v) => v === 'true')
const ListQuery = z.strictObject({
  portal: z.string().optional(),
  source: z.enum(MEMORY_SOURCES).optional(),
  pinned: flag.optional(),
  stale: flag.optional(),
  q: z.string().max(300).optional(),
})

/** A UUIDv7, as the store makes them. */
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

const STATUS: Record<MemoryErrorCode, 400 | 404 | 409> = {
  invalid_fact: 400,
  secret: 400,
  unknown_portal: 400,
  too_many_facts: 409,
  too_many_pinned: 409,
  unknown_fact: 404,
}

/** A store refusal as `{ error, message }`; anything else is thrown on. */
function refused(c: Context, err: unknown): Response {
  if (err instanceof MemoryError) {
    return c.json({ error: err.code, message: err.message }, STATUS[err.code])
  }
  throw err
}

const body = async (c: Context): Promise<unknown> => await c.req.json().catch(() => null)

/**
 * /v1/memory (admins only, #151): Silas's memory facts. GET lists them (filters `portal`,
 * `source`, `pinned`, `stale`; `q` keeps those holding any of its words); POST adds the owner's
 * own; PATCH edits one's text, portal or class; pin, unpin and confirm ("still true") one; DELETE
 * forgets one; POST /forget-all forgets every fact, or one portal's; GET /export answers every
 * fact with all its fields. The store's refusal is `{ error, message }`, never the fact's text.
 */
export function memoryRoutes(store: MemoryStore): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()
  r.use(requireScope(ADMIN))

  r.get('/', async (c) => {
    const query = ListQuery.safeParse(c.req.query())
    if (!query.success) return c.json({ error: 'invalid_request', issues: query.error.issues }, 400)
    const { q, portal, source, pinned, stale } = query.data
    const filter: FactFilter = {
      ...(portal === undefined ? {} : { portal }),
      ...(source === undefined ? {} : { source }),
      ...(pinned === undefined ? {} : { pinned }),
      ...(stale === undefined ? {} : { stale }),
    }
    const facts = q === undefined ? await store.list(filter) : await store.search(q, filter)
    return c.json({ facts })
  })

  r.get('/export', async (c) => c.json(await store.export()))

  r.post('/', async (c) => {
    const parsed = AddBody.safeParse(await body(c))
    if (!parsed.success) {
      return c.json({ error: 'invalid_request', issues: parsed.error.issues }, 400)
    }
    const { text, portal, sensitivity, pinned } = parsed.data
    try {
      const fact = await store.add({
        text,
        portal: portal ?? 'general',
        source: 'owner',
        ...(sensitivity === undefined ? {} : { sensitivity }),
        ...(pinned === undefined ? {} : { pinned }),
      })
      return c.json({ fact }, 201)
    } catch (err) {
      return refused(c, err)
    }
  })

  r.post('/forget-all', async (c) => {
    const parsed = ForgetAllBody.safeParse(await body(c))
    if (!parsed.success) {
      return c.json({ error: 'invalid_request', issues: parsed.error.issues }, 400)
    }
    const { portal } = parsed.data
    return c.json({ forgot: await store.forgetAll(portal === undefined ? {} : { portal }) })
  })

  r.patch('/:id', async (c) => {
    const id = c.req.param('id')
    if (!ID.test(id)) return c.json({ error: 'unknown_fact', message: 'No such memory fact.' }, 404)
    const parsed = EditBody.safeParse(await body(c))
    if (!parsed.success) {
      return c.json({ error: 'invalid_request', issues: parsed.error.issues }, 400)
    }
    const { text, portal, sensitivity } = parsed.data
    const patch: FactPatch = {
      ...(text === undefined ? {} : { text }),
      ...(portal === undefined ? {} : { portal }),
      ...(sensitivity === undefined ? {} : { sensitivity }),
    }
    try {
      return c.json({ fact: await store.edit(id, patch) })
    } catch (err) {
      return refused(c, err)
    }
  })

  const one = (path: string, run: (id: string) => Promise<unknown>) =>
    r.post(path, async (c) => {
      const id = c.req.param('id') ?? ''
      if (!ID.test(id)) {
        return c.json({ error: 'unknown_fact', message: 'No such memory fact.' }, 404)
      }
      try {
        return c.json({ fact: await run(id) })
      } catch (err) {
        return refused(c, err)
      }
    })
  one('/:id/pin', (id) => store.pin(id, true))
  one('/:id/unpin', (id) => store.pin(id, false))
  one('/:id/confirm', (id) => store.confirm(id))

  r.delete('/:id', async (c) => {
    const id = c.req.param('id')
    const gone = ID.test(id) && (await store.forget(id))
    return gone
      ? c.json({ forgot: 1 })
      : c.json({ error: 'unknown_fact', message: 'No such memory fact.' }, 404)
  })

  return r
}
