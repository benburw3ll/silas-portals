// Telegram's way in (intake lane): /cheaper and /deals, and photos captioned "cheaper" or
// "receipt", taken before Silas sees them. Claims decide on the caption alone, with no AI; a
// sentence goes to Silas, who has deals.find. Every expected failure answers a plain line.
import {
  ActionError,
  defineCommand,
  type CommandDef,
  type CommandReply,
  type IncomingPhoto,
  type PluginContext,
} from '@silas/sdk'
import { RECEIPT_TYPES, type Depth, type Hunt } from '../contract.ts'
import { fits, huntCeilingUsd, IDENTIFY_CEILING_USD } from './budget.ts'
import { identifyPhoto } from './identify.ts'
import { formatMoney } from './money.ts'
import { readAndNote } from './receipts.ts'
import { emitUpdated, listHunts, openHuntFor, queueHunt } from './store.ts'

export const INTAKE_TIMEOUT_MS = 60_000

/** Captions that ask for a hunt for the product in the photo. */
const HUNT_CAPTIONS: ReadonlySet<string> = new Set([
  'cheaper',
  'deal',
  'find cheaper',
  'cheaper version',
])
const RECEIPT_CAPTION = 'receipt'

/** What a photo's caption asks for: a hunt, a receipt, or null for a caption that isn't ours. */
export function captionAsk(caption: string): 'hunt' | 'receipt' | null {
  const c = caption
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/\s*\?$/, '')
  if (HUNT_CAPTIONS.has(c)) return 'hunt'
  if (c === RECEIPT_CAPTION) return 'receipt'
  return null
}

const USAGE =
  'Send `/cheaper` and the product, such as `/cheaper Acme peanut butter 16 oz`; start with `deep` to search harder. Or send a photo of it captioned "cheaper", or a receipt captioned "receipt".'

const plural = (n: number, one: string): string => `${String(n)} ${one}${n === 1 ? '' : 's'}`

/** An expected failure's own words, or a plain line for anything else (logged, never thrown). */
function failed(err: unknown, what: string, ctx: PluginContext): CommandReply {
  if (err instanceof ActionError) {
    ctx.log.info({ code: err.code }, `${what} refused`)
    return { text: err.message }
  }
  // Not the message: an error from the database can carry the query's values.
  ctx.log.warn({ state: 'failed' }, what)
  return { text: 'Something went wrong there; try again in a moment.' }
}

/** Whether a hunt of this depth fits in what the caps leave now; the hunts job waits when not. */
const huntFits = async (depth: Depth, ctx: PluginContext): Promise<boolean> =>
  fits(await ctx.ai.usage(), await huntCeilingUsd(ctx.ai, depth, true), { sweep: false }).ok

const ON_ITS_WAY = 'is already on its way; the results come by message.'

/** "/cheaper <words>": queues a quick hunt, or a deep one after a leading "deep". */
async function cheaper(arg: string, ctx: PluginContext): Promise<CommandReply> {
  let query = arg.trim().replace(/\s+/g, ' ')
  let depth: Depth = 'quick'
  const deep = /^deep(\s+|$)/i.exec(query)
  if (deep !== null) {
    depth = 'deep'
    query = query.slice(deep[0].length)
  }
  if (query.length < 2) return { text: USAGE }
  if (query.length > 300) return { text: 'That is too long to hunt for; keep it to one product.' }
  let room: boolean
  try {
    // Asking twice queues one hunt, as deals.find does: a second could spend the budget again.
    if ((await openHuntFor(query, ctx)) !== null) {
      return { text: `A hunt for **${query}** ${ON_ITS_WAY}` }
    }
    await queueHunt(
      {
        query,
        baseline: { price: null, store: null, size: null },
        depth,
        generics: true,
        askedVia: 'telegram',
      },
      ctx,
    )
    room = await huntFits(depth, ctx)
  } catch (err) {
    return failed(err, 'hunt', ctx)
  }
  if (!room) {
    return {
      text: `Queued a hunt for **${query}**. It waits for AI budget and runs when there is room.`,
    }
  }
  return {
    text:
      depth === 'deep'
        ? `Hunting hard for **${query}**: everywhere, used, refurbished, open box and odd shops too. It takes a few minutes; the results come by message.`
        : `Hunting for **${query}**. The results come by message in a few minutes.`,
  }
}

/** One hunt as a line: what, how it stands and its best find. */
function huntLine(h: Hunt): string {
  const what = `**${h.query}**`
  switch (h.status) {
    case 'queued':
      return `- ${what}: queued`
    case 'running':
      return `- ${what}: hunting now`
    case 'waiting':
      return `- ${what}: waiting for AI budget`
    case 'cancelled':
      return `- ${what}: cancelled`
    case 'failed':
      return `- ${what}: failed${h.error === null ? '' : ` (${h.error})`}`
    case 'done': {
      const b = h.best
      if (b === null) return `- ${what}: nothing cheaper found`
      const pct = b.savingsPct === null ? '' : `, ${String(Math.round(b.savingsPct))}% less`
      return `- ${what}: ${b.store} at ${formatMoney(b.landed)}${pct}`
    }
  }
}

/** "/deals": the latest five hunts. */
async function latest(ctx: PluginContext): Promise<CommandReply> {
  let hunts: Hunt[]
  try {
    hunts = await listHunts({ limit: 5 }, ctx)
  } catch (err) {
    return failed(err, 'list of hunts', ctx)
  }
  if (hunts.length === 0) return { text: `No hunts yet. ${USAGE}` }
  return { text: ['**Latest hunts**', ...hunts.map(huntLine)].join('\n') }
}

/** A photo captioned "cheaper": what it shows, then a hunt for it with its shelf price. */
async function huntPhoto(photo: IncomingPhoto, ctx: PluginContext): Promise<CommandReply> {
  try {
    const fit = fits(await ctx.ai.usage(), IDENTIFY_CEILING_USD, { sweep: false })
    if (!fit.ok) return { text: fit.reason }
    const product = await identifyPhoto({ mediaType: photo.mediaType, data: photo.data }, ctx)
    const tag = product.price === null ? '' : ` (${formatMoney(product.price)} on the tag)`
    if ((await openHuntFor(product.query, ctx)) !== null) {
      return { text: `That looks like **${product.query}**${tag}. A hunt for it ${ON_ITS_WAY}` }
    }
    await queueHunt(
      {
        query: product.query,
        baseline: { price: product.price, store: null, size: product.size },
        depth: 'quick',
        generics: true,
        askedVia: 'photo',
      },
      ctx,
    )
    const next = (await huntFits('quick', ctx))
      ? 'Hunting for it for less; the results come by message.'
      : 'The hunt waits for AI budget and runs when there is room.'
    return { text: `That looks like **${product.query}**${tag}. ${next}` }
  } catch (err) {
    return failed(err, 'photo', ctx)
  }
}

const isReceiptType = (t: string): t is (typeof RECEIPT_TYPES)[number] =>
  (RECEIPT_TYPES as readonly string[]).includes(t)

/** A photo captioned "receipt": its lines noted as purchases. */
async function receiptPhoto(photo: IncomingPhoto, ctx: PluginContext): Promise<CommandReply> {
  if (!isReceiptType(photo.mediaType)) {
    return { text: 'Send the receipt as a JPEG or PNG photo.' }
  }
  try {
    const read = await readAndNote({ mediaType: photo.mediaType, data: photo.data }, ctx)
    await emitUpdated(ctx)
    const from = read.store ?? 'the receipt'
    return {
      text: `Read ${plural(read.lines, 'line')} from ${from}; noted on ${plural(read.items.length, 'item')}.`,
    }
  } catch (err) {
    return failed(err, 'receipt', ctx)
  }
}

export const commands: CommandDef[] = [
  defineCommand({
    command: 'cheaper',
    description: 'Find a product for less: /cheaper <product>, or a photo captioned "cheaper"',
    timeoutMs: INTAKE_TIMEOUT_MS,
    run: cheaper,
    photo: {
      claim: (photo) => captionAsk(photo.caption),
      run: (ask, photo, ctx) =>
        ask === 'receipt' ? receiptPhoto(photo, ctx) : huntPhoto(photo, ctx),
    },
  }),
  defineCommand({
    command: 'deals',
    description: 'The latest hunts for deals and what they found',
    run: (_arg, ctx) => latest(ctx),
  }),
]
