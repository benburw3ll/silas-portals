// /v1/commands (#504): the command bar's three routes, under the `commands` scope (or admin). The
// bar lists the running portals' commands, runs one through the PluginCommands Telegram uses (the
// same time limit, the same owner chain, noted the same way), and asks Silas only when the owner
// presses Ctrl+Enter, through assistant.ask under the AI caps as the hub's Ask does. Core's own
// Telegram commands (/reset, /rules, …) aren't plugin commands, so they are never found here.
//
// The desktop prompt's plan (ADR-0049, #975): POST /plan is one turn of Silas on the prompt's own
// chat, in which every change is held; its answer is Silas's read-back and the list of what was
// held, each with the exact input that would run. POST /plan/:id/run is the owner's Save, with
// the numbers of the items kept, run once and with no AI; POST /plan/:id/cancel ends the plan.
// None of them reads a portal's data by itself or changes a setting.
//
// Logs hold the command, its portal, the status and the time, and a plan's id and counts: never
// the arg, the reply, the text, an input or a result.
import { ActionError, MAX_ALERT_PHOTO_BYTES, type CommandReply } from '@silas/sdk'
import { Hono } from 'hono'
import { z } from 'zod'
import { MAX_PLAN_TEXT } from '../../assistant/actions.ts'
import { COMMANDS } from '../../auth/scopes.ts'
import { MAX_PLAN_ITEMS, PlanError, type Plans } from '../../confirm/plan.ts'
import { errFields, type Logger } from '../../log.ts'
import type { Caller, PluginHost } from '../../plugins/host.ts'
import type { PluginCommands } from '../../telegram/commands.ts'
import { requireScope, type AuthVariables } from '../middleware/auth.ts'

/** Read as Telegram's dispatcher reads a line: the name lowercased, the arg's words single-spaced. */
const RunBody = z.strictObject({
  /** The command's name, with or without its slash: "echo" or "/echo". */
  command: z
    .string()
    .regex(/^\/?[a-z][a-z0-9_]{0,31}$/i)
    .transform((s) => s.replace(/^\//, '').toLowerCase()),
  arg: z
    .string()
    .max(4000)
    .default('')
    .transform((s) => s.trim().split(/\s+/).join(' ')),
})
const AskBody = z.strictObject({ text: z.string().trim().min(1).max(4000) })
const PlanBody = z.strictObject({ text: z.string().trim().min(1).max(MAX_PLAN_TEXT) })
const KeepBody = z.strictObject({
  keep: z.array(z.int().min(1).max(MAX_PLAN_ITEMS)).min(1).max(MAX_PLAN_ITEMS),
})

/** How long a Save may run: each item ends at its own action's time limit before this. */
const PLAN_RUN_MS = 5 * 60_000

/** A press that ran nothing, as /v1/confirms answers one (confirms.ts). */
const PLAN_STATUS = { unknown_plan: 404, expired: 409, not_pending: 409, bad_keep: 400 } as const
const PLAN_MESSAGE = {
  unknown_plan: 'There is no such plan.',
  expired: 'That plan has run out. Ask again.',
  not_pending: 'That plan was already saved or cancelled. Ask again.',
  bad_keep: 'The plan has no such item.',
} as const

/** Whom the bar's asks are noted as, as the hub's are noted as its token's. */
export const BAR_CALLER: Caller = { kind: 'http', id: 'bar' }

/** The reply as the bar draws it: its light Markdown as text, its buttons, its photo inline. */
export interface BarReply {
  text: string
  buttons: { text: string; command: string }[][]
  /** A data URL, or null: none, or over the 10 MB a reply's photo may be. */
  photo: string | null
}

function barReply(reply: CommandReply): BarReply {
  const { photo } = reply
  return {
    text: reply.text,
    // A slash line only, as Telegram's buttons must be (toTelegram); any other is left out.
    buttons: (reply.buttons ?? [])
      .map((row) =>
        row
          .filter((b) => b.command.startsWith('/') && b.command.length <= 4000)
          .map(({ text, command }) => ({ text, command })),
      )
      .filter((row) => row.length > 0),
    photo:
      photo === undefined || photo.data.byteLength > MAX_ALERT_PHOTO_BYTES
        ? null
        : `data:${photo.mediaType};base64,${Buffer.from(photo.data).toString('base64')}`,
  }
}

const elapsed = (t0: number) => Math.round(performance.now() - t0)

export function commandRoutes(deps: {
  commands: PluginCommands
  host: PluginHost
  plans: Plans
  log: Logger
}): Hono<{ Variables: AuthVariables }> {
  const { commands, host, plans } = deps
  const log = deps.log.child({ component: 'commands' })
  const r = new Hono<{ Variables: AuthVariables }>()
  r.use(requireScope(COMMANDS))

  r.get('/', (c) => c.json({ commands: commands.list() }))

  r.post('/run', async (c) => {
    const body = RunBody.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'invalid_request', issues: body.error.issues }, 400)
    const { command: name, arg } = body.data
    const found = commands.find(name)
    if (found === undefined) {
      // A switched-off portal's says so, as Telegram's does; anything else is no command at all.
      const off = commands.off(name)
      return c.json(
        off === null
          ? { error: 'unknown_command', message: `No portal answers /${name}.` }
          : { error: 'portal_off', message: off },
        404,
      )
    }
    const t0 = performance.now()
    const fields = { command: name, portal: found.pluginId }
    try {
      const reply = await commands.reply(found, arg, c.req.raw.signal)
      if (reply.photo !== undefined && reply.photo.data.byteLength > MAX_ALERT_PHOTO_BYTES) {
        log.warn({ ...fields, bytes: reply.photo.data.byteLength }, "a reply's photo was too big")
      }
      log.info({ ...fields, ms: elapsed(t0) }, 'the bar ran a command')
      return c.json(barReply(reply))
    } catch (err) {
      log.warn({ ...fields, ms: elapsed(t0), err: errFields(err) }, 'a command from the bar failed')
      if (err instanceof ActionError) {
        return c.json({ error: err.code, message: err.message }, err.status)
      }
      return c.json({ error: 'command_failed', message: `/${name} failed.` }, 500)
    }
  })

  r.post('/ask', async (c) => {
    const body = AskBody.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'invalid_request', issues: body.error.issues }, 400)
    const t0 = performance.now()
    // The hub's own way to Silas, so the caps reserve and refuse exactly as they do for it.
    const outcome = await host.call(
      'assistant.ask',
      { text: body.data.text },
      { signal: c.req.raw.signal, caller: BAR_CALLER },
    )
    log.info({ ok: outcome.ok, ms: elapsed(t0) }, 'the bar asked Silas')
    if (!outcome.ok) {
      const { status, error, message } = outcome
      return c.json({ error, ...(message === undefined ? {} : { message }) }, status)
    }
    const out = outcome.output as {
      text: string
      usd: number
      model: unknown
      confirms?: unknown[]
    }
    // A question Silas left (#290) needs the hub's Confirm, which the bar has none of: it says so.
    return c.json({
      text: out.text,
      usd: out.usd,
      model: out.model,
      asks: out.confirms?.length ?? 0,
    })
  })

  r.post('/plan', async (c) => {
    const body = PlanBody.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'invalid_request', issues: body.error.issues }, 400)
    const t0 = performance.now()
    // One turn under the caps, which reserve and refuse as they do for the hub's Ask.
    const outcome = await host.call(
      'assistant.plan',
      { text: body.data.text },
      { signal: c.req.raw.signal, caller: BAR_CALLER },
    )
    if (!outcome.ok) {
      log.info({ ok: false, ms: elapsed(t0) }, 'the prompt asked Silas for a plan')
      const { status, error, message } = outcome
      return c.json({ error, ...(message === undefined ? {} : { message }) }, status)
    }
    const out = outcome.output as {
      text: string
      usd: number
      model: unknown
      held?: { tool: string; action: string; label: string; input: unknown }[]
    }
    // The list is the held calls themselves, never Silas's words about them.
    const plan = await plans.create(out.held ?? [])
    log.info(
      { ok: true, plan: plan?.id ?? null, items: plan?.items.length ?? 0, ms: elapsed(t0) },
      'the prompt asked Silas for a plan',
    )
    return c.json({ text: out.text, usd: out.usd, model: out.model, plan })
  })

  /** A plan's id from the path; null for anything that can't be one. */
  const planId = (raw: string | undefined): number | null => {
    const id = Number(raw)
    return Number.isSafeInteger(id) && id > 0 ? id : null
  }
  const refused = (err: unknown) => {
    if (!(err instanceof PlanError)) throw err
    return { error: err.code, message: PLAN_MESSAGE[err.code], status: PLAN_STATUS[err.code] }
  }

  r.post('/plan/:id/run', async (c) => {
    const id = planId(c.req.param('id'))
    if (id === null)
      return c.json({ error: 'unknown_plan', message: PLAN_MESSAGE.unknown_plan }, 404)
    const body = KeepBody.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'invalid_request', issues: body.error.issues }, 400)
    try {
      // Not the request's signal: a window that closes must not stop a write halfway.
      const results = await plans.run(id, body.data.keep, AbortSignal.timeout(PLAN_RUN_MS))
      return c.json({ results })
    } catch (err) {
      const { status, ...why } = refused(err)
      return c.json(why, status)
    }
  })

  r.post('/plan/:id/cancel', async (c) => {
    const id = planId(c.req.param('id'))
    if (id === null)
      return c.json({ error: 'unknown_plan', message: PLAN_MESSAGE.unknown_plan }, 404)
    try {
      await plans.cancel(id)
      return c.json({ cancelled: true })
    } catch (err) {
      const { status, ...why } = refused(err)
      return c.json(why, status)
    }
  })

  return r
}
