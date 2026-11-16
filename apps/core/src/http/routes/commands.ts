// /v1/commands (#504): the command bar's three routes, under the `commands` scope (or admin). The
// bar lists the running portals' commands, runs one through the PluginCommands Telegram uses (the
// same time limit, the same owner chain, noted the same way), and asks Silas only when the owner
// presses Ctrl+Enter, through assistant.ask under the AI caps as the hub's Ask does. Core's own
// Telegram commands (/reset, /rules, …) aren't plugin commands, so they are never found here.
// Logs hold the command, its portal, the status and the time: never the arg, the reply or the text.
import { ActionError, MAX_ALERT_PHOTO_BYTES, type CommandReply } from '@silas/sdk'
import { Hono } from 'hono'
import { z } from 'zod'
import { COMMANDS } from '../../auth/scopes.ts'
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
  log: Logger
}): Hono<{ Variables: AuthVariables }> {
  const { commands, host } = deps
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

  return r
}
