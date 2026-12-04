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

/** A dry run of an unsaved spec (#158), with a sample payload for an event trigger. */
const DryRunSpec = z.strictObject({
  spec: z.unknown(),
  params: Params.optional(),
  payload: z.unknown().optional(),
})
const DryRunSaved = z.strictObject({ payload: z.unknown().optional() })

/** The hub's "Runs without asking" switch (ADR-0082): on gives the owner's OK, off takes it. */
const OkSwitch = z.strictObject({ ok: z.boolean() })

/**
 * /v1/automations (admins only, #109): list and get every automation; create and edit the
 * owner's own (`core.<slug>`); switch any on or off and set its params; delete the owner's own
 * (a portal's default can only be switched off). A refused save answers 400 with each problem
 * naming its field. #158 adds the dry run (`POST /dry-run`, `POST /:id/dry-run`) and the run
 * log (`GET /:id/runs?limit=`).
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
      // `message` lets a client that keeps only the message show every problem (#937).
      return c.json(
        { error: 'invalid_automation', message: err.problems.join('; '), problems: err.problems },
        400,
      )
    }
    if (err instanceof NotFound) return c.json({ error: 'unknown_automation' }, 404)
    if (err instanceof NotAllowed)
      return c.json({ error: 'not_allowed', message: err.message }, 409)
    throw err
  }

  r.get('/', async (c) => c.json({ automations: await engine.list() }))

  // The dry run (#158): what would happen if the trigger came now. It changes, sends and stores
  // nothing; what it answers is for the admin and is never logged. The admin's own screen, so it
  // asks a spec's checks (ADR-0088) and shows their readings.
  r.post('/dry-run', async (c) => {
    const parsed = DryRunSpec.safeParse(await body(c))
    if (!parsed.success) return c.json({ error: 'invalid_input', issues: parsed.error.issues }, 400)
    const { spec, params, payload } = parsed.data
    try {
      return c.json(
        await engine.dryRun({
          ask: true,
          spec,
          ...(params === undefined ? {} : { params }),
          ...(payload === undefined ? {} : { payload }),
        }),
      )
    } catch (err) {
      return failed(c, err)
    }
  })

  r.post('/:id/dry-run', async (c) => {
    const raw = await body(c)
    const parsed = DryRunSaved.safeParse(raw ?? {})
    if (!parsed.success) return c.json({ error: 'invalid_input', issues: parsed.error.issues }, 400)
    const { payload } = parsed.data
    try {
      return c.json(
        await engine.dryRun({
          ask: true,
          id: c.req.param('id'),
          ...(payload === undefined ? {} : { payload }),
        }),
      )
    } catch (err) {
      return failed(c, err)
    }
  })

  // The run log (#158): metadata only, newest first.
  r.get('/:id/runs', async (c) => {
    const limit = Number(c.req.query('limit') ?? '50')
    try {
      const runs = await engine.runs(c.req.param('id'), Number.isFinite(limit) ? limit : 50)
      return c.json({ runs })
    } catch (err) {
      return failed(c, err)
    }
  })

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

  // The owner's OK (ADR-0082 decision 3): the hub's "Runs without asking" switch, on this
  // router's admin scope like every other change here. It gives the OK for the spec and the
  // values as they are now (core's own stamp, never the request's) and takes it away; nothing
  // in the body but the switch is read.
  r.post('/:id/ok', async (c) => {
    const parsed = OkSwitch.safeParse(await body(c))
    if (!parsed.success) return c.json({ error: 'invalid_input', issues: parsed.error.issues }, 400)
    const id = c.req.param('id')
    try {
      if (!parsed.data.ok) return c.json(await engine.takeOk(id, 'hub'))
      const view = await engine.get(id)
      if (view === undefined) return c.json({ error: 'unknown_automation' }, 404)
      if (view.asks.length === 0) {
        return c.json(
          { error: 'not_allowed', message: 'None of its calls asks: there is nothing to allow.' },
          409,
        )
      }
      return c.json(await engine.giveOk(id, 'hub'))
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
