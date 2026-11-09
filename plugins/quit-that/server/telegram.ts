// Quit That in Telegram (ADR-0014), answered by core without the assistant, so it costs no AI
// unless the habit's fresh take is on or asked for.
// - A habit's name or alias, sent alone, is claimed: it starts that habit's check-in.
// - /quit lists the habits as buttons; /quit <name> checks in.
// - The check-in's buttons log the decision once ("had" or "wait"), ask for a fresh take, and
//   undo. They carry ids only: "/quit had <habit id> <check-in id>", "/quit undo <entry id>".
// - A habit with presets gets a second row, one button per preset, which logs a use with it:
//   "/quit had <habit id> <check-in id> <preset index>" (an index, never the preset's name).
// - Easing (#445): "/quit easing <name>" or "how is <name> going" sent alone gives the summary,
//   "/quit easing" every habit's line; "how is it going" is left to the assistant.
import { defineCommand, type CommandButton, type PluginContext } from '@silas/sdk'
import type { z } from 'zod'
import type { Easing, Status } from '../contract.ts'
import {
  clock,
  duration,
  easingLine,
  easingSummary,
  lastLine,
  limitLine,
  minutesSince,
  ordinal,
  pacingLine,
  perDay,
  unitOf,
  VERDICT_EMOJI,
  VERDICT_LABEL,
} from '../shared.ts'
import { freshTakeFor, FRESH_TIMEOUT_MS } from './ai.ts'
import {
  active,
  find,
  logEntry,
  newCheckInId,
  normalize,
  rememberLine,
  statusOf,
  undoEntry,
  type HabitRow,
} from './habits.ts'

type StatusData = z.output<typeof Status>

const DECIDE = /^(had|wait|fresh)\s+([0-9a-f]{8})\s+([\w-]{1,16})(?:\s+([0-4]))?$/
const CHECK_IN = /^c\s+([0-9a-f]{8})$/
const UNDO = /^undo\s+(\d{1,12})$/
const EASING = /^easing(?:\s+(.+))?$/i
/** "how is <name> going", as normalize() leaves it. */
const HOW_IS = /^how is (.+) going$/

const GONE = { text: "That habit isn't tracked any more." }
const ZWSP = String.fromCharCode(0x200b)

/**
 * Text from a research file, kept plain under core's Markdown (md2html escapes <, > and &, then
 * reads **bold** and `code`): every * is followed by a zero-width space, so no two touch, and a
 * backtick becomes '.
 */
const plainText = (s: string) => s.replace(/\*/g, `*${ZWSP}`).replace(/`/g, "'")
/** Core's Markdown has no links: a bare https link on its own line, which Telegram shows. */
const plainLink = (url: string) => url.replace(/\*/g, '%2A').replace(/`/g, '%60')

/** The easing summary as Telegram Markdown: the finding's text kept plain. */
function easingText(s: StatusData, e: z.output<typeof Easing>): string {
  const r = e.recovery
  const p = r && { title: plainText(r.source.title), url: plainLink(r.source.url) }
  const recovery = r && p && { ...r, claim: plainText(r.claim), source: { ...r.source, ...p } }
  const words = { unit: unitOf(s), sinceLast: s.minutesSinceLast }
  return `**${s.name}**: how it's going\n${easingSummary({ ...e, recovery }, words)}`
}

/**
 * The check-in as Telegram Markdown: where things stand, then a fresh take, or else the research,
 * the inspiring line or the benefits, the first there is.
 */
export function checkInText(
  s: StatusData,
  timeZone: string,
  fresh: { text: string | null; note: string | null } | null = null,
  showEasing = true,
): string {
  const lines = [
    `${VERDICT_EMOJI[s.verdict]} **${s.name}** check-in`,
    limitLine(s),
    lastLine(s, timeZone),
    `**${VERDICT_LABEL[s.verdict]}:** ${s.reason}`,
  ]
  if (s.pacing !== null) lines.push(pacingLine(s.pacing))
  if (showEasing && s.easing !== null) lines.push(easingLine(s.easing, { unit: unitOf(s) }))
  if (s.waited > 0) lines.push(`Urges waited out today: ${String(s.waited)}`)
  lines.push('')
  if (fresh?.text != null) {
    lines.push(`✨ ${fresh.text}`)
    return lines.join('\n')
  }
  const { earned, ahead } = s.benefits
  if (s.evidence !== null) {
    // Approved research for the time since the last use (#444), instead of the benefit list.
    const e = s.evidence
    const when = e.inMinutes === 0 ? '✓ Now' : `In ${duration(e.inMinutes)}`
    const strength = `${e.strength.charAt(0).toUpperCase()}${e.strength.slice(1)} evidence`
    lines.push(
      '**If you wait:**',
      `- ${when}: ${plainText(e.claim)}`,
      `${strength}: ${plainText(e.source.title)} (${String(e.source.year)})`,
      plainLink(e.source.url),
    )
  } else if (s.inspiration !== null) {
    // No research fits: a line from the owner's own numbers (#446), before the benefit list.
    lines.push('**If you wait:**', s.inspiration.text)
  } else if (earned.length === 0 && ahead.length === 0) {
    lines.push('No benefits saved yet. Add them in the Quit That widget.')
  } else {
    lines.push('**If you wait:**')
    for (const b of earned) lines.push(`- ✓ Already (${duration(b.afterMinutes)}): ${b.text}`)
    for (const b of ahead) lines.push(`- In ${duration(b.inMinutes)}: ${b.text}`)
  }
  if (fresh?.note != null) lines.push('', `(${fresh.note})`)
  return lines.join('\n')
}

function decisionButtons(
  habitId: string,
  checkInId: string,
  withFresh: boolean,
  presets: readonly { name: string }[],
): CommandButton[][] {
  const rows: CommandButton[][] = [
    [
      { text: '✅ Having one', command: `/quit had ${habitId} ${checkInId}` },
      { text: "⏳ I'll wait", command: `/quit wait ${habitId} ${checkInId}` },
    ],
  ]
  if (presets.length > 0) {
    rows.push(
      presets.map((p, i) => ({
        text: p.name,
        command: `/quit had ${habitId} ${checkInId} ${String(i)}`,
      })),
    )
  }
  if (withFresh)
    rows.push([{ text: '✨ Fresh take', command: `/quit fresh ${habitId} ${checkInId}` }])
  return rows
}

/** What a logged decision means today. */
export function loggedText(
  s: StatusData,
  kind: 'had' | 'waited',
  at: string,
  timeZone: string,
  now: Date,
): string {
  if (kind === 'waited') {
    const since = minutesSince(s.lastAt, now)
    const counting = since === null ? '' : ` ${duration(since)} since your last one, and counting.`
    const urges = s.waited === 1 ? '1 urge' : `${String(s.waited)} urges`
    return `⏳ Waited out. That's ${urges} waited out today.${counting}`
  }
  const limit = s.plan.limit
  if (s.limitBy === 'amount') {
    // The limit counts the amount: say today's total against it.
    const unit = unitOf(s)
    const logged = `✅ Logged: your ${ordinal(s.count)} today, at ${clock(at, timeZone)}`
    if (s.plan.phase === 'measuring' || limit === null) {
      return `${logged}, ${perDay(s.total)}${unit} today. Measuring this week, so no limit yet.`
    }
    const over =
      s.total > limit ? ` That's ${perDay(s.total - limit)}${unit} over today's limit.` : ''
    return `${logged}, ${perDay(s.total)} of ${String(limit)}${unit} today.${over}`
  }
  const where =
    s.plan.phase === 'measuring' || limit === null
      ? ' Measuring this week, so no limit yet.'
      : s.count < limit
        ? ` ${String(limit - s.count)} left under today's limit of ${String(limit)}.`
        : s.count === limit
          ? ` That's today's limit of ${String(limit)}.`
          : ` That's ${String(s.count - limit)} over today's limit of ${String(limit)}.`
  return `✅ Logged: your ${ordinal(s.count)} today, at ${clock(at, timeZone)}.${where}`
}

export function quitCommand(opts: { freshTimeoutMs?: number } = {}) {
  const timeoutMs = opts.freshTimeoutMs ?? FRESH_TIMEOUT_MS
  const tz = (ctx: PluginContext) => ctx.owner().timeZone

  async function checkIn(ctx: PluginContext, row: HabitRow) {
    const s = await statusOf(ctx, row)
    const id = newCheckInId()
    const fresh = row.freshAi ? await freshTakeFor(ctx, s, timeoutMs) : null
    // Remembered only when shown: a fresh take replaces the line (#446).
    if (fresh?.text == null && s.inspiration !== null) {
      await rememberLine(ctx, row, s.inspiration.id)
    }
    return {
      text: checkInText(s, tz(ctx), fresh, row.easingLine),
      buttons: decisionButtons(row.id, id, fresh?.text == null, row.presets),
    }
  }

  /** "/quit easing [name]": one habit's summary, or every habit's line; no AI either way. */
  async function easing(ctx: PluginContext, ref: string | undefined) {
    const list = await active(ctx)
    if (list.length === 0) return { text: 'No habits yet. Add one in the Quit That widget.' }
    if (ref !== undefined) {
      const row = await find(ctx, ref)
      if (row === undefined) {
        const names = list.map((h) => h.name).join(', ')
        return { text: `No habit called "${ref.trim()}". Yours: ${names}.` }
      }
      const s = await statusOf(ctx, row)
      ctx.log.info({ habit: row.id }, 'easing asked')
      return { text: easingText(s, s.easing) }
    }
    const lines = await Promise.all(
      list.map(async (row) => {
        const s = await statusOf(ctx, row)
        return `- ${row.name}: ${easingLine(s.easing, { unit: unitOf(s) })}`
      }),
    )
    ctx.log.info({ habits: list.length }, 'easing asked')
    return {
      text: ['**Quit That**: is it easing? Tap one for more.', ...lines].join('\n'),
      buttons: list.map((row) => [{ text: row.name, command: `/quit easing ${row.id}` }]),
    }
  }

  return defineCommand({
    command: 'quit',
    description: 'Quit That: check in before having one. Sending a habit’s name alone works too.',
    claim: async (text, ctx) => {
      const key = normalize(text)
      const list = await active(ctx)
      const named = (name: string) =>
        list.find((h) => [h.name, ...h.aliases].some((n) => normalize(n) === name))
      // "how is <name> going" gives the easing summary; "how is it going" stays a chat.
      const how = HOW_IS.exec(key)?.[1]
      if (how !== undefined && how !== 'it') {
        const row = named(how)
        if (row !== undefined) return `easing ${row.id}`
      }
      const row = named(key)
      return row === undefined ? null : `c ${row.id}`
    },
    run: async (arg, ctx) => {
      const decide = DECIDE.exec(arg)
      // A preset index goes with "had" only.
      if (decide !== null && (decide[4] === undefined || decide[1] === 'had')) {
        const [, verb = '', habitId = '', checkInId = '', index] = decide
        const row = await find(ctx, habitId)
        if (row === undefined) return GONE
        if (verb === 'fresh') {
          const s = await statusOf(ctx, row)
          const fresh = await freshTakeFor(ctx, s, timeoutMs)
          return {
            text: checkInText(s, tz(ctx), fresh, row.easingLine),
            buttons: decisionButtons(row.id, checkInId, false, row.presets),
          }
        }
        const kind = verb === 'had' ? 'had' : 'waited'
        const preset = index === undefined ? undefined : row.presets[Number(index)]
        if (index !== undefined && preset === undefined) {
          return { text: "That preset isn't there any more." }
        }
        const saved = await logEntry(ctx, row, {
          kind,
          checkInId,
          ...(preset === undefined ? {} : { method: preset.name }),
        })
        if (saved.alreadyLogged) {
          return {
            text: `Already logged from this check-in (${saved.kind === 'had' ? 'had one' : 'waited'}).`,
          }
        }
        const s = await statusOf(ctx, row)
        return {
          text: loggedText(s, kind, saved.at, tz(ctx), ctx.now()),
          buttons: [[{ text: '↩ Undo', command: `/quit undo ${String(saved.entryId)}` }]],
        }
      }
      const undo = UNDO.exec(arg)
      if (undo !== null) {
        const result = await undoEntry(ctx, Number(undo[1]))
        return { text: result.undone ? '↩ Undone.' : result.message }
      }
      const byId = CHECK_IN.exec(arg)
      if (byId !== null) {
        const row = await find(ctx, byId[1] ?? '')
        return row === undefined ? GONE : await checkIn(ctx, row)
      }
      const asked = EASING.exec(arg.trim())
      if (asked !== null) return await easing(ctx, asked[1])
      if (arg.trim() !== '') {
        const row = await find(ctx, arg)
        if (row !== undefined) return await checkIn(ctx, row)
      }
      const list = await active(ctx)
      if (list.length === 0) {
        return { text: 'No habits yet. Add one in the Quit That widget.' }
      }
      const unknown = arg.trim() === '' ? '' : `No habit called "${arg.trim()}". `
      const lines = await Promise.all(
        list.map(async (row) => `- ${row.name}: ${limitLine(await statusOf(ctx, row))}`),
      )
      return {
        text: [`${unknown}**Quit That**: tap one to check in.`, ...lines].join('\n'),
        buttons: list.map((row) => [{ text: row.name, command: `/quit c ${row.id}` }]),
      }
    },
  })
}
