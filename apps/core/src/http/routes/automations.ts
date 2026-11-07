import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { ADMIN } from '../../auth/scopes.ts'
import { AutomationError } from '../../automations/checks.ts'
import { NotAllowed, NotFound, type AutomationEngine } from '../../automations/engine.ts'
import { requireScope, type AuthVariables } from '../middleware/auth.ts'

const Title = z.string().trim().min(1).max(100)
const Description = z.string().trim().max(500)
const Params = z.record(z.string(), z.unknown())

const Create = z.strictObject({
  /** The name after "core.": the automation's id is "core.<slug>". */
  slug: z.string(),
  title: Title,
  description: Description.optional(),
  spec: z.unknown(),
  params: Params.optional(),
  on: z.boolean().optional(),
})

const Patch = z.strictObject({
  title: Title.optional(),
  description: Description.optional(),
  spec: z.unknown().optional(),
  params: Params.optional(),
  on: z.boolean().optional(),
})

/**
 * /v1/automations (admins only, #109): list and get every automation; create and edit the
 * owner's own (`core.<slug>`); switch any on or off and set its params; delete the owner's own
 * (a portal's default can only be switched off). A refused save answers 400 with each problem
 * naming its field.
 */
export function automationRoutes(engine: AutomationEngine): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()
  r.use(requireScope(ADMIN))

  const body = async (c: Context): Promise<unknown> => {
    try {
      return (await c.req.json()) as unknown
    } catch {
      return undefined
    }
  }
  const failed = (c: Context, err: unknown) => {
    if (err instanceof AutomationError) {
      return c.json({ error: 'invalid_automation', problems: err.problems }, 400)
    }
    if (err instanceof NotFound) return c.json({ error: 'unknown_automation' }, 404)
    if (err instanceof NotAllowed)
      return c.json({ error: 'not_allowed', message: err.message }, 409)
    throw err
  }

  r.get('/', async (c) => c.json({ automations: await engine.list() }))

  r.get('/:id', async (c) => {
    const view = await engine.get(c.req.param('id'))
    return view === undefined ? c.json({ error: 'unknown_automation' }, 404) : c.json(view)
  })

  r.post('/', async (c) => {
    const parsed = Create.safeParse(await body(c))
    if (!parsed.success) return c.json({ error: 'invalid_input', issues: parsed.error.issues }, 400)
    const { slug, title, description, spec, params, on } = parsed.data
    try {
      const view = await engine.create({
        slug,
        title,
        spec,
        ...(description === undefined ? {} : { description }),
        ...(params === undefined ? {} : { params }),
        ...(on === undefined ? {} : { on }),
      })
      return c.json(view, 201)
    } catch (err) {
      return failed(c, err)
    }
  })

  r.patch('/:id', async (c) => {
    const parsed = Patch.safeParse(await body(c))
    if (!parsed.success) return c.json({ error: 'invalid_input', issues: parsed.error.issues }, 400)
    const { title, description, spec, params, on } = parsed.data
    try {
      return c.json(
        await engine.edit(c.req.param('id'), {
          ...(title === undefined ? {} : { title }),
          ...(description === undefined ? {} : { description }),
          ...(spec === undefined ? {} : { spec }),
          ...(params === undefined ? {} : { params }),
          ...(on === undefined ? {} : { on }),
        }),
      )
    } catch (err) {
      return failed(c, err)
    }
  })

  r.delete('/:id', async (c) => {
    try {
      await engine.remove(c.req.param('id'))
      return c.json({ deleted: true })
    } catch (err) {
      return failed(c, err)
    }
  })

  return r
}
