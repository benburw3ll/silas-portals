// PUT /v1/activity/sample (#510, ADR-0036 decision 6): the shell's PC activity samples. Core hands
// each to the PC activity portal through its internal `activity.sample`, the one way a raw reading
// reaches it, and answers what the shell reads next. Nothing of a sample is logged or echoed.
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { ACTIVITY } from '../../auth/scopes.ts'
import type { Caller, PluginHost } from '../../plugins/host.ts'
import type { PortalSwitches } from '../../plugins/switches.ts'
import { requireScope, type AuthVariables } from '../middleware/auth.ts'

const PORTAL = 'activity'
/** A sample is a few short fields; anything bigger is refused before it is read. */
export const MAX_SAMPLE_BODY = 2048

/** The shell's sample; the portal's contract checks it again, with its own limits. */
const Body = z.strictObject({
  at: z.iso.datetime(),
  exe: z.string().min(1).max(128).optional(),
  locked: z.boolean().optional(),
  idleSeconds: z.int().min(0).max(10_000_000).optional(),
  title: z.string().max(300).optional(),
})

/** What the shell does with the portal off: read nothing, and send only its minute heartbeat. */
const OFF = { collect: false, titles: false } as const

/** Core's own call (ADR-0036 decision 6), kept to this file: `pnpm check` allows it here alone. */
const SHELL: Caller = { kind: 'core', id: 'shell' }

export function activityRoutes(
  host: PluginHost,
  switches: Pick<PortalSwitches, 'list'>,
): Hono<{ Variables: AuthVariables }> {
  /**
   * Whether the portal runs and its switch is on now: a switch made while core runs applies at
   * the restart it brings, and a sample in between is dropped unread (decision 1).
   */
  const on = async () =>
    host.registry.plugins.some((p) => p.manifest.id === PORTAL) &&
    (await switches.list()).some((s) => s.id === PORTAL && s.on)

  const r = new Hono<{ Variables: AuthVariables }>()
  r.use(requireScope(ACTIVITY))
  // Exactly the shell's own token: the admin's passes requireScope, and never sends a sample.
  r.use(async (c, next) => {
    if (!c.get('auth').scopes.includes(ACTIVITY)) {
      return c.json({ error: 'forbidden', scope: ACTIVITY }, 403)
    }
    await next()
    return undefined
  })

  r.put(
    '/sample',
    bodyLimit({ maxSize: MAX_SAMPLE_BODY, onError: (c) => c.json({ error: 'too_large' }, 413) }),
    async (c) => {
      const body = Body.safeParse(await c.req.json().catch(() => null))
      if (!body.success) {
        // Where and what kind, never the value.
        const issues = body.error.issues.map(({ path, code }) => ({ path, code }))
        return c.json({ error: 'invalid_input', issues }, 400)
      }
      // Off in this home: nothing is called, and the shell reads nothing (decision 1).
      if (!(await on())) return c.json(OFF)
      const outcome = await host.call(`${PORTAL}.sample`, body.data, {
        signal: c.req.raw.signal,
        caller: SHELL,
      })
      if (outcome.ok) return c.json(outcome.output)
      // The code alone: a message or issues could only echo the sample.
      return c.json({ error: outcome.error }, outcome.status)
    },
  )

  return r
}
