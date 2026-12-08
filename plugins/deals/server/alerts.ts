// Deals's alerts (ADR-0015): what reaches the owner over Telegram unasked. deals.found carries
// the results of a hunt the owner asked for; deals.cheaper the finds of the portal's own sweep.
// Keys are hunt ids, never text.
import {
  defineAlert,
  type AlertAnswer,
  type AlertDef,
  type AlertMessage,
  type AlertPress,
  type PluginContext,
} from '@silas/sdk'
import { z } from 'zod'
import type { AnswerLine, Condition, Hunt, Offer } from '../contract.ts'
import { addToBasket } from './cart.ts'
import { formatMoney, winnerOf } from './money.ts'
import { NEW_HERE_HINT } from './stack.ts'
import { setWatch, getItem, markHunted } from './staples.ts'
import { emitUpdated, getHunt, linkItem, queueHunt } from './store.ts'

/** How many offers a message lists. */
const TOP = 3
const MAX_SUMMARY_CHARS = 700

/** The store as a link to its product page, or its name alone. A ")" would end the link early. */
const storeLink = ({ store, url }: Offer): string =>
  url === null
    ? `**${store}**`
    : `**[${store.replace(/[[\]\n]/g, ' ').trim()}](${url.replace(/\(/g, '%28').replace(/\)/g, '%29')})**`

/** A second-hand condition in a line (#1431); new says nothing. */
const CONDITION_WORDS: Partial<Record<Condition, string>> = {
  open_box: 'open box',
  refurbished: 'refurbished',
  used: 'used',
}

/**
 * One offer as a plain line: the store as a link, its total (or "fees unknown" beside the price
 * when delivery or fees are unknown, never as a total: #1165), a second-hand condition (#1431),
 * what it costs once money comes back and on the next order (#1187), how far it is under a
 * free-delivery minimum, savings, the coupon, and a discount it just misses.
 */
export function offerLine(o: Offer): string {
  const parts = [storeLink(o), formatMoney(o.landed)]
  if (!o.landedKnown) parts.push('fees unknown')
  const condition = CONDITION_WORDS[o.condition]
  if (condition !== undefined) parts.push(condition)
  if (o.after !== null) parts.push(`${formatMoney(o.after)} after money back`)
  if (o.repeat !== null) parts.push(`${formatMoney(o.repeat)} on the next order`)
  if (o.shortOfFree !== null) {
    parts.push(`${formatMoney(o.shortOfFree)} under the free-delivery minimum`)
  }
  if (o.savingsPct !== null && o.savingsPct > 0) {
    parts.push(`${String(Math.round(o.savingsPct))}% less${o.landedKnown ? '' : ' before fees'}`)
  }
  // "with" only when the price has it taken off (#1186); else it is a coupon to look at.
  if (o.coupon !== null) {
    const used = o.landed.minor < o.price.minor + (o.shipping?.minor ?? 0)
    parts.push(used ? `with ${o.coupon}` : `coupon: ${o.coupon}`)
  }
  // One that a little more, or a word from the owner, would make count.
  const near = o.discounts.find((d) => d.needs !== null || d.why === NEW_HERE_HINT)
  if (near !== undefined && near.why !== null) parts.push(`${near.label} (${near.why})`)
  return `- ${parts.join(', ')}`
}

const cut = (text: string, most: number) =>
  text.length <= most ? text : `${text.slice(0, most - 1).trimEnd()}…`

/** The winner's line with its store, exactly as the offer has it, as the link to its page. */
function linked(line: AnswerLine, winner: Offer | null): string {
  if (line.kind !== 'winner' || winner?.url == null || !line.text.includes(winner.store)) {
    return line.text
  }
  return line.text.replace(winner.store, () => storeLink(winner))
}

/**
 * The text of a finished hunt: its answer, one fact a line (#1171), the winner's store as its
 * link. A hunt saved before the answer was kept reads as before: its verdict and top offers.
 */
export function resultsText(hunt: Hunt): string {
  const lines = [`**Deals:** ${hunt.query}`]
  if (hunt.answer.length > 0) {
    const winner = winnerOf(hunt.offers, hunt.baseline)
    lines.push(...hunt.answer.map((l) => linked(l, winner)))
    return lines.join('\n')
  }
  if (hunt.summary !== null && hunt.summary.trim() !== '')
    lines.push(cut(hunt.summary.trim(), MAX_SUMMARY_CHARS))
  const top = hunt.offers.slice(0, TOP)
  if (top.length === 0) lines.push('Nothing cheaper turned up.')
  else lines.push(...top.map(offerLine))
  return lines.join('\n')
}

/**
 * The message for the results of a hunt the owner asked for: the answer's lines, then the one
 * button (#1170), All finds and, on a quick hunt, Search deeper. An alert button can't open a
 * link, so another store's find keeps its link in the winner line. Watch it is the body's.
 */
export function foundMessage(hunt: Hunt): AlertMessage {
  const row = []
  if (hunt.act?.kind === 'amazon_basket') row.push({ text: hunt.act.label, id: 'basket' })
  if (hunt.offers.length > 0) row.push({ text: 'All finds', id: 'all' })
  if (hunt.depth === 'quick') row.push({ text: 'Search deeper', id: 'deeper' })
  return { text: resultsText(hunt), ...(row.length > 0 ? { buttons: [row] } : {}) }
}

/** The most finds the All finds answer lists, and its longest text (Telegram's is 4,096). */
const MAX_ALL = 12
const MAX_TEXT = 3_900

/** The answer with every find under it, and where the rest of the hunt is. */
function allFinds(hunt: Hunt): string {
  const text = [
    resultsText(hunt),
    '',
    '**All finds:**',
    ...hunt.offers.slice(0, MAX_ALL).map(offerLine),
    '',
    'Open Deals in the hub to watch it or mark a find right or wrong.',
  ].join('\n')
  return cut(text, MAX_TEXT)
}

/** The message for a watched item the sweep found cheaper. */
export function cheaperMessage(hunt: Hunt, best: Offer): AlertMessage {
  const pct = best.savingsPct === null ? '' : ` ${String(Math.round(best.savingsPct))}% less`
  const text = [
    `**Cheaper:** ${hunt.query}${pct}`,
    resultsText(hunt).split('\n').slice(1).join('\n'),
  ]
    .filter((l) => l !== '')
    .join('\n')
  const row = [
    ...(hunt.depth === 'quick' ? [{ text: 'Search deeper', id: 'deeper' }] : []),
    { text: 'Stop watching', id: 'unwatch' },
  ]
  return { text, buttons: [row] }
}

/** A hunt the owner asked for that waits for the AI budget. */
export function waitingMessage(query: string, reason: string): AlertMessage {
  return {
    text: `**Deals:** ${query}\nThis hunt waits for AI budget: ${reason} It runs by itself when there is room.`,
    silent: true,
  }
}

/** A hunt the owner asked for that failed for good. */
export function failedMessage(query: string, error: string): AlertMessage {
  return { text: `**Deals:** ${query}\nThe hunt failed: ${error}` }
}

/** Answers a press on either alert. The answer keeps the results, so the owner still has them. */
async function press({ key, button }: AlertPress, ctx: PluginContext): Promise<AlertAnswer> {
  const hunt = await getHunt(key, ctx)
  if (hunt === null) return { text: 'That hunt is gone.', resolve: true }
  const keep = (line: string) => ({ text: `${resultsText(hunt)}\n\n${line}`, resolve: true })
  // The owner's press is the ask: only now does the find go in the Amazon basket (#1170).
  if (button === 'basket') return keep((await addToBasket(hunt, ctx)).note)
  if (button === 'all') return { text: allFinds(hunt), resolve: true }
  if (button === 'watch') {
    const item = await setWatch(
      hunt.query,
      {
        price: hunt.baseline.price,
        store: hunt.baseline.store,
        size: hunt.baseline.size,
        watch: true,
      },
      ctx,
    )
    await linkItem(hunt.id, item.id, ctx)
    await markHunted(item.id, ctx)
    await emitUpdated(ctx)
    return keep('Watching it: I hunt for it again by myself and say when it is cheaper.')
  }
  if (button === 'deeper') {
    await queueHunt(
      {
        query: hunt.query,
        baseline: hunt.baseline,
        depth: 'deep',
        generics: hunt.generics,
        askedVia: 'telegram',
        itemId: hunt.itemId,
      },
      ctx,
    )
    await emitUpdated(ctx)
    return keep(
      'Searching hard: everywhere, used, refurbished, open box and odd shops too. The results come in a few minutes.',
    )
  }
  if (button === 'unwatch' && hunt.itemId !== null) {
    const item = await getItem(hunt.itemId, ctx)
    if (item !== null) {
      await setWatch(item.name, { price: null, store: null, size: null, watch: false }, ctx)
      await emitUpdated(ctx)
    }
    return keep('Stopped watching it.')
  }
  return { text: resultsText(hunt), resolve: true }
}

export const found: AlertDef = defineAlert({
  name: 'deals.found',
  title: 'Hunt results',
  description: 'Sent when a hunt you asked for ends, with the best offers it found.',
  onButton: press,
})

const CheaperOptions = z.object({
  huntsPerDay: z
    .int()
    .min(0)
    .max(5)
    .default(1)
    .describe('Watched items hunted again by itself each day; 0 for never.'),
  minSavingsPct: z
    .number()
    .min(1)
    .max(90)
    .default(10)
    .describe('The least savings, in percent, worth a message.'),
})

export const cheaper: AlertDef<typeof CheaperOptions> = defineAlert({
  name: 'deals.cheaper',
  title: 'Found it cheaper',
  description: 'Sent when the daily hunt for a watched item finds it for less than you pay now.',
  options: CheaperOptions,
  onButton: press,
})
