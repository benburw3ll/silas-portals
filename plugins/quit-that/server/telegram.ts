// Quit That in Telegram (ADR-0014), answered by core without the assistant, so it costs no AI
// unless the habit's fresh take is on or asked for.
// - A habit's name or alias, sent alone, is claimed: it starts that habit's check-in.
// - /quit lists the habits as buttons; /quit <name> checks in.
// - The check-in's buttons log the decision once ("had" or "wait"), ask for a fresh take, and
//   undo. They carry ids only: "/quit had <habit id> <check-in id>", "/quit undo <entry id>".
// - A habit with products gets rows of them (#1361), up to 6, most used first, each logging its
//   default size once: "/quit had <habit id> <check-in id> p<product id>" (an id, never a name).
//   ✅ Having one logs the default product. An old button's preset index n is the product with
//   sort n. A product's name or alias sent alone opens its habit's check-in, that product first.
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
  toThousandth,
  unitOf,
  verdictEmoji,
  VERDICT_LABEL,
} from '../shared.ts'
import { freshTakeFor, FRESH_TIMEOUT_MS } from './ai.ts'
import { sizeWords } from './dose.ts'
import { NO_LINE } from './inspiration.ts'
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
import {
  defaultSize,
  doseAt,
  productsOf,
  trackedProducts,
  useStats,
  type ProductRow,
} from './products.ts'

type StatusData = z.output<typeof Status>

/** "had <habit> <check-in>", with an old button's preset index or a product's id (#1361). */
const DECIDE = /^(had|wait|fresh)\s+([0-9a-f]{8})\s+([\w-]{1,16})(?:\s+(?:([0-4])|p(\d{1,9})))?$/
/** "c <habit>", with the product to put first when its name was what the owner sent. */
const CHECK_IN = /^c\s+([0-9a-f]{8})(?:\s+p(\d{1,9}))?$/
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
  /** A product's id, with "had" (#1361). */
  product?: number
}

/** The most products a check-in offers (#1361), and how many to a row. */
export const OFFERED_PRODUCTS = 6
const PER_ROW = 3

/**
 * The products a check-in offers (#1361): the most used in the last 30 days first, then the
 * owner's order, at most OFFERED_PRODUCTS; `first` (a product the owner named) leads.
 */
export async function offered(
  ctx: PluginContext,
  row: HabitRow,
  first?: number,
): Promise<ProductRow[]> {
  const stats = await useStats(ctx, row.id, ctx.dayOf())
  const used = (p: ProductRow) => stats.get(p.id)?.uses30 ?? 0
  // A stable sort: products used as often keep the owner's order.
  const list = [...(await productsOf(ctx, [row.id]))].sort((a, b) => used(b) - used(a))
  const lead = list.filter((p) => p.id === first)
  return [...lead, ...list.filter((p) => p.id !== first)].slice(0, OFFERED_PRODUCTS)
}

/**
 * The check-in's decisions: Having one and I'll wait, rows of products (three a row), then a
 * fresh take.
 */
export function decisions(
  withFresh: boolean,
  products: readonly { id: number; name: string }[],
): Decision[][] {
  const rows: Decision[][] = [
    [
      { text: '✅ Having one', verb: 'had' },
      { text: "⏳ I'll wait", verb: 'wait' },
    ],
  ]
  for (let i = 0; i < products.length; i += PER_ROW) {
    rows.push(
      products.slice(i, i + PER_ROW).map((p) => ({ text: p.name, verb: 'had', product: p.id })),
    )
  }
  if (withFresh) rows.push([{ text: '✨ Fresh take', verb: 'fresh' }])
  return rows
}

/** The decisions as /quit's buttons: "/quit had <habit id> <check-in id> [p<product id>]". */
function decisionButtons(
  habitId: string,
  checkInId: string,
  withFresh: boolean,
  products: readonly { id: number; name: string }[],
): CommandButton[][] {
  return decisions(withFresh, products).map((row) =>
    row.map((d) => ({
      text: d.text,
      command: `/quit ${d.verb} ${habitId} ${checkInId}${d.product === undefined ? '' : ` p${String(d.product)}`}`,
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
): Promise<{ text: string; fresh: boolean; line: string }> {
  const s = await statusOf(ctx, row)
  const fresh = opts.ai && row.freshAi ? await freshTakeFor(ctx, s, opts.timeoutMs) : null
  // The line shown, or NO_LINE when research, a fresh take or the benefits showed instead (#446).
  // Without `remember`, the caller remembers `line` once the message went.
  const line = fresh?.text == null && s.inspiration !== null ? s.inspiration.id : NO_LINE
  if (opts.remember) await rememberLine(ctx, row, line)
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
  choice: { index?: number; productId?: number } = {},
): Promise<{ text: string; entryId: number | null }> {
  // A use is a product when the habit has them (#1361): the one pressed, an old button's preset
  // index (the product with that sort), or for ✅ Having one the default product.
  let product: ProductRow | undefined
  if (kind === 'had') {
    const list = await productsOf(ctx, [row.id])
    if (choice.productId !== undefined) {
      product = list.find((p) => p.id === choice.productId)
      if (product === undefined)
        return { text: "That product isn't there any more.", entryId: null }
    } else if (choice.index !== undefined) {
      product = list.find((p) => p.sort === choice.index)
      if (product === undefined) return { text: "That preset isn't there any more.", entryId: null }
    } else product = list[0]
  }
  const saved = await logEntry(ctx, row, {
    kind,
    checkInId,
    ...(product === undefined ? {} : { method: String(product.id) }),
  })
  if (saved.alreadyLogged) {
    const was = saved.kind === 'had' ? 'had one' : 'waited'
    return { text: `Already logged from this check-in (${was}).`, entryId: null }
  }
  const s = await statusOf(ctx, row)
  const size = product === undefined ? null : defaultSize(product)
  const had =
    product === undefined || size === null
      ? undefined
      : {
          name: product.name,
          size: size.size,
          sizeUnit: product.sizeUnit,
          sizeName: size.name,
          dose: doseAt(product, size.size, row.amountUnit),
        }
  const text = loggedText(s, kind, saved.at, ctx.owner().timeZone, ctx.now(), had)
  return { text, entryId: saved.entryId }
}

/** A product logged, as the reply names it (#1361). */
export interface LoggedProduct {
  name: string
  size: number
  sizeUnit: string
  sizeName: string | null
  /** The dose of one, in the habit's unit. */
  dose: number
}

/** The day after a product log: "340 of 400 mg", "3 of 5 · 340 mg", "3 · 340 mg" (#1361). */
function todayWords(s: StatusData): string {
  const limit = s.plan.limit
  const dose =
    s.amount !== null && s.amountUnit !== null ? ` · ${toThousandth(s.amount)} ${s.amountUnit}` : ''
  if (s.limitBy === 'amount' && limit !== null) {
    return `${perDay(s.total)} of ${String(limit)}${unitOf(s)}`
  }
  return limit === null
    ? `${String(s.count)}${dose}`
    : `${String(s.count)} of ${String(limit)}${dose}`
}

/**
 * What a logged decision means today. A product's use names it, its size and dose, then the day
 * (#1361): "✅ Logged Product A 500 ml: 160 mg, your 3rd today at 2:05 PM. Today: 340 of 400 mg."
 */
export function loggedText(
  s: StatusData,
  kind: 'had' | 'waited',
  at: string,
  timeZone: string,
  now: Date,
  product?: LoggedProduct,
): string {
  if (kind === 'waited') {
    const since = minutesSince(s.lastAt, now)
    const counting = since === null ? '' : ` ${duration(since)} since your last one, and counting.`
    const urges = s.waited === 1 ? '1 urge' : `${String(s.waited)} urges`
    return `⏳ Waited out. That's ${urges} waited out today.${counting}`
  }
  if (product !== undefined) {
    const sized = sizeWords(product.size, product.sizeUnit, product.sizeName)
    const dose = s.amountUnit === null ? '' : `: ${toThousandth(product.dose)} ${s.amountUnit}`
    return `✅ Logged ${product.name} ${sized}${dose}, your ${ordinal(s.count)} today at ${clock(at, timeZone)}. Today: ${todayWords(s)}.`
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

  async function checkIn(ctx: PluginContext, row: HabitRow, first?: number) {
    const { text, fresh } = await checkInMessage(ctx, row, { timeoutMs, ai: true, remember: true })
    checkedInOn(ctx, row.id)
    const products = await offered(ctx, row, first)
    return { text, buttons: decisionButtons(row.id, newCheckInId(), !fresh, products) }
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
      if (row !== undefined) return `c ${row.id}`
      // A product's name or alias alone (#1361): its habit's check-in, with it first; only when
      // one product alone has it. A longer message is Silas's.
      const hits = (await trackedProducts(ctx)).filter((p) =>
        [p.name, ...p.aliases].some((n) => normalize(n) === key),
      )
      const [hit] = hits
      return hits.length === 1 && hit !== undefined ? `c ${hit.habitId} p${String(hit.id)}` : null
    },
    run: async (arg, ctx) => {
      const decision = DECIDE.exec(arg)
      // A preset index or a product goes with "had" only.
      const chosen = decision?.[4] !== undefined || decision?.[5] !== undefined
      if (decision !== null && (!chosen || decision[1] === 'had')) {
        const [, verb = '', habitId = '', checkInId = '', index, productId] = decision
        const row = await find(ctx, habitId)
        if (row === undefined) return GONE
        if (verb === 'fresh') {
          const s = await statusOf(ctx, row)
          const fresh = await freshTakeFor(ctx, s, timeoutMs)
          return {
            text: checkInText(s, tz(ctx), fresh, row.easingLine, row.halfLifeMinutes),
            buttons: decisionButtons(row.id, checkInId, false, await offered(ctx, row)),
          }
        }
        const kind = verb === 'had' ? 'had' : 'waited'
        const done = await decide(ctx, row, kind, checkInId, {
          ...(index === undefined ? {} : { index: Number(index) }),
          ...(productId === undefined ? {} : { productId: Number(productId) }),
        })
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
        const first = byId[2] === undefined ? undefined : Number(byId[2])
        return row === undefined ? GONE : await checkIn(ctx, row, first)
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
