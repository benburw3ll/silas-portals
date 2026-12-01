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
// - checkInMessage(), decisions() and decide() are shared with a button's check-in alert (#512,
//   prompt.ts), so a check-in reads the same and logs once whichever way it came.
import { defineCommand, type CommandButton, type PluginContext } from '@silas/sdk'
import type { z } from 'zod'
import type { Easing, Status } from '../contract.ts'
import {
  clock,
  doseToday,
  duration,
  easingLine,
  easingSummary,
  inYouLine,
  lastLine,
  limitLine,
  minutesSince,
  ordinal,
  pacingLine,
  perDay,
  unitOf,
  verdictEmoji,
  VERDICT_LABEL,
} from '../shared.ts'
import { freshTakeFor, FRESH_TIMEOUT_MS } from './ai.ts'
import {
  active,
  checkedInOn,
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
  halfLifeMinutes: number | null = null,
): string {
  const lines = [
    `${verdictEmoji(s.verdict)} **${s.name}** check-in`,
    limitLine(s),
    lastLine(s, timeZone),
    // A habit tracked only has no verdict (#1357): its reason alone.
    s.verdict === null ? s.reason : `**${VERDICT_LABEL[s.verdict]}:** ${s.reason}`,
  ]
  // The estimate from the owner's half-life (#1362), only when one is set.
  const inYou = inYouLine(s, halfLifeMinutes)
  if (inYou !== null) lines.push(inYou)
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

/** One of a check-in's decisions, for either way it reaches the owner (#512). */
export interface Decision {
  text: string
  verb: 'had' | 'wait' | 'fresh'
  /** A preset's index, with "had". */
  preset?: number
}

/** The check-in's decisions: Having one and I'll wait, a row of presets, then a fresh take. */
export function decisions(withFresh: boolean, presets: readonly { name: string }[]): Decision[][] {
  const rows: Decision[][] = [
    [
      { text: '✅ Having one', verb: 'had' },
      { text: "⏳ I'll wait", verb: 'wait' },
    ],
  ]
  if (presets.length > 0) {
    rows.push(presets.map((p, i) => ({ text: p.name, verb: 'had', preset: i })))
  }
  if (withFresh) rows.push([{ text: '✨ Fresh take', verb: 'fresh' }])
  return rows
}

/** The decisions as /quit's buttons: "/quit had <habit id> <check-in id> [<preset index>]". */
function decisionButtons(
  habitId: string,
  checkInId: string,
  withFresh: boolean,
  presets: readonly { name: string }[],
): CommandButton[][] {
  return decisions(withFresh, presets).map((row) =>
    row.map((d) => ({
      text: d.text,
      command: `/quit ${d.verb} ${habitId} ${checkInId}${d.preset === undefined ? '' : ` ${String(d.preset)}`}`,
    })),
  )
}

/**
 * A check-in's text, for /quit and a button's alert alike (#512): where things stand, and a fresh
 * take when the habit's switch is on and `ai` allows one. A line shown is remembered (#446).
 */
export async function checkInMessage(
  ctx: PluginContext,
  row: HabitRow,
  opts: { timeoutMs: number; ai: boolean; remember: boolean },
): Promise<{ text: string; fresh: boolean; line: string | null }> {
  const s = await statusOf(ctx, row)
  const fresh = opts.ai && row.freshAi ? await freshTakeFor(ctx, s, opts.timeoutMs) : null
  // Remembered only when shown: a fresh take replaces the line (#446). Without `remember`, the
  // caller remembers `line` once the message went.
  const line = fresh?.text == null && s.inspiration !== null ? s.inspiration.id : null
  if (opts.remember && line !== null) await rememberLine(ctx, row, line)
  return {
    text: checkInText(s, ctx.owner().timeZone, fresh, row.easingLine, row.halfLifeMinutes),
    fresh: fresh?.text != null,
    line,
  }
}

/**
 * Logs a check-in's decision once, for /quit's buttons and a button's alert alike (#512): a second
 * press for the same check-in, from either, logs nothing more. Answers what it means, and the
 * entry's id when this press logged it.
 */
export async function decide(
  ctx: PluginContext,
  row: HabitRow,
  kind: 'had' | 'waited',
  checkInId: string,
  presetIndex?: number,
): Promise<{ text: string; entryId: number | null }> {
  const preset = presetIndex === undefined ? undefined : row.presets[presetIndex]
  if (presetIndex !== undefined && preset === undefined) {
    return { text: "That preset isn't there any more.", entryId: null }
  }
  const saved = await logEntry(ctx, row, {
    kind,
    checkInId,
    ...(preset === undefined ? {} : { method: preset.name }),
  })
  if (saved.alreadyLogged) {
    const was = saved.kind === 'had' ? 'had one' : 'waited'
    return { text: `Already logged from this check-in (${was}).`, entryId: null }
  }
  const s = await statusOf(ctx, row)
  const text = loggedText(s, kind, saved.at, ctx.owner().timeZone, ctx.now())
  return { text, entryId: saved.entryId }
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
  // The day's dose beside the count, for a habit with a unit whose limit counts uses (#1358).
  const dose = doseToday(s)
  const withDose = dose === null ? '' : `, ${dose} today`
  if (s.plan.phase === 'tracking') {
    // Tracking only (#1357): today's count (the total in amount mode), with no limit to say.
    const total = s.limitBy === 'amount' ? `, ${perDay(s.total)}${unitOf(s)} today` : withDose
    return `✅ Logged: your ${ordinal(s.count)} today, at ${clock(at, timeZone)}${total}. Tracking only, so no limit.`
  }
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
  return `✅ Logged: your ${ordinal(s.count)} today, at ${clock(at, timeZone)}${withDose}.${where}`
}

export function quitCommand(opts: { freshTimeoutMs?: number } = {}) {
  const timeoutMs = opts.freshTimeoutMs ?? FRESH_TIMEOUT_MS
  const tz = (ctx: PluginContext) => ctx.owner().timeZone

  async function checkIn(ctx: PluginContext, row: HabitRow) {
    const { text, fresh } = await checkInMessage(ctx, row, { timeoutMs, ai: true, remember: true })
    checkedInOn(ctx, row.id)
    return { text, buttons: decisionButtons(row.id, newCheckInId(), !fresh, row.presets) }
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
      const decision = DECIDE.exec(arg)
      // A preset index goes with "had" only.
      if (decision !== null && (decision[4] === undefined || decision[1] === 'had')) {
        const [, verb = '', habitId = '', checkInId = '', index] = decision
        const row = await find(ctx, habitId)
        if (row === undefined) return GONE
        if (verb === 'fresh') {
          const s = await statusOf(ctx, row)
          const fresh = await freshTakeFor(ctx, s, timeoutMs)
          return {
            text: checkInText(s, tz(ctx), fresh, row.easingLine, row.halfLifeMinutes),
            buttons: decisionButtons(row.id, checkInId, false, row.presets),
          }
        }
        const kind = verb === 'had' ? 'had' : 'waited'
        const done = await decide(
          ctx,
          row,
          kind,
          checkInId,
          index === undefined ? undefined : Number(index),
        )
        if (done.entryId === null) return { text: done.text }
        return {
          text: done.text,
          buttons: [[{ text: '↩ Undo', command: `/quit undo ${String(done.entryId)}` }]],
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
