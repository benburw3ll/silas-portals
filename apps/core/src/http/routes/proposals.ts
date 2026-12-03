import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { ADMIN } from '../../auth/scopes.ts'
import { ProposalError, type ProposalService } from '../../proposals/service.ts'
import { eventView, proposalView } from '../../proposals/view.ts'
import { requireScope, type AuthVariables } from '../middleware/auth.ts'

const Patch = z
  .strictObject({
    title: z.string().optional(),
    why: z.string().optional(),
    payload: z
      .unknown()
      .refine((v) => v !== null, 'a payload, not null')
      .optional(),
  })
  .refine((p) => Object.values(p).some((v) => v !== undefined), 'nothing to change')

/** The body of an approve: a kind with its own buttons names the one pressed (#513). */
const Approve = z.strictObject({ choice: z.string().min(1).max(32).optional() })

const STATUS = {
  invalid_proposal: 400,
  unknown_proposal: 404,
  not_pending: 409,
  expired: 409,
  too_many_pending: 409,
  daily_limit: 409,
  duplicate: 409,
  declined_before: 409,
} as const

/**
 * /v1/proposals (admins only, #148): the inbox and its history, one proposal with its events,
 * and the owner's decisions from the hub: approve, reject, and an edit that supersedes it.
 * Approve here and the Telegram press are the only ways a proposal applies.
 */
export function proposalRoutes(proposals: ProposalService): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()
  r.use(requireScope(ADMIN))

  const idOf = (c: Context): number | null => {
    const id = Number(c.req.param('id'))
    return Number.isSafeInteger(id) && id > 0 ? id : null
  }
  const failed = (c: Context, err: unknown) => {
    if (!(err instanceof ProposalError)) throw err
    if (err.code === 'invalid_proposal') {
      return c.json({ error: err.code, problems: err.problems }, 400)
    }
    return c.json({ error: err.code }, STATUS[err.code])
  }

  // The change line names actions by their labels (#812), as the Telegram door's does.
  const view = (row: Parameters<typeof proposalView>[0]) =>
    proposalView(row, (p) => proposals.changeLine(p))
  // A kind's own buttons (#513) go with each pending one, so the hub shows them.
  const withButtons = (row: Parameters<typeof proposalView>[0]) => {
    const buttons = proposals.buttonsOf(row.kind)
    return { ...view(row), ...(buttons === null ? {} : { buttons }) }
  }

  r.get('/', async (c) =>
    c.json({
      pending: (await proposals.pending()).map(withButtons),
      history: (await proposals.history()).map(view),
    }),
  )

  r.get('/:id', async (c) => {
    const id = idOf(c)
    const row = id === null ? undefined : await proposals.get(id)
    if (id === null || row === undefined) return c.json({ error: 'unknown_proposal' }, 404)
    return c.json({
      proposal: view(row),
      events: (await proposals.events(id)).map(eventView),
    })
  })

  r.patch('/:id', async (c) => {
    const id = idOf(c)
    if (id === null) return c.json({ error: 'unknown_proposal' }, 404)
    let raw: unknown
    try {
      raw = await c.req.json()
    } catch {
      raw = undefined
    }
    const parsed = Patch.safeParse(raw)
    if (!parsed.success) return c.json({ error: 'invalid_input', issues: parsed.error.issues }, 400)
    const { title, why, payload } = parsed.data
    try {
      const row = await proposals.edit(
        id,
        {
          ...(title === undefined ? {} : { title }),
          ...(why === undefined ? {} : { why }),
          ...(payload === undefined ? {} : { payload }),
        },
        'hub',
      )
      return c.json({ proposal: view(row) })
    } catch (err) {
      return failed(c, err)
    }
  })

  for (const decision of ['approve', 'reject'] as const) {
    r.post(`/:id/${decision}`, async (c) => {
      const id = idOf(c)
      if (id === null) return c.json({ error: 'unknown_proposal' }, 404)
      // An approve may name the kind's button (#513); the service checks it against the kind.
      let choice: string | undefined
      if (decision === 'approve') {
        const text = await c.req.text()
        // A choice is a short id: a longer body is not one.
        if (text.length > 1024) return c.json({ error: 'invalid_input' }, 400)
        let raw: unknown
        try {
          raw = text.trim() === '' ? {} : (JSON.parse(text) as unknown)
        } catch {
          raw = null
        }
        const parsed = Approve.safeParse(raw)
        if (!parsed.success) {
          return c.json({ error: 'invalid_input', issues: parsed.error.issues }, 400)
        }
        choice = parsed.data.choice
      }
      try {
        const row =
          decision === 'approve'
            ? await proposals.approve(id, 'hub', choice)
            : await proposals.reject(id, 'hub')
        return c.json({ proposal: view(row) })
      } catch (err) {
        return failed(c, err)
      }
    })
  }

  return r
}
