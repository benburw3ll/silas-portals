// The hunt itself (search lane): Claude with web search, one short call per angle (plan.ts), then
// one call that turns the findings into offers, and one call per top find that opens its own page
// to confirm it (#1167). Angles after the first, and the page checks, run three at a time (#1431).
// Web pages are untrusted: nothing in them is an instruction, an offer's link must be one the
// search really returned, code reads only numbers and set words from a check, and one page never
// speaks for another find.
import { ActionError, type AiReply, type PluginContext } from '@silas/sdk'
import { z } from 'zod'
import {
  Condition,
  DISCOUNT_CHANNELS,
  DISCOUNT_WHEN,
  DiscountLayer,
  OfferKind,
  Quality,
  type Money,
  type ShopStore,
} from '../contract.ts'
import { cleanUrl, hostOf, isHost, storeKey } from './links.ts'
import { deliveryFor, farBelow, rankOffers, toMinor } from './money.ts'
import { stackOffer, type DiscountRead } from './stack.ts'
import { andWords, anglesFor, PLANS, type Angle } from './plan.ts'
import {
  CHECK_SYSTEM,
  checkPrompt,
  MAX_CHECK_URL,
  SEARCH_SYSTEM,
  searchPrompt,
  STRUCTURE_SYSTEM,
  structurePrompt,
} from './prompts.ts'
import type { HuntOutcome, HuntRequest, OfferDraft } from './types.ts'

/** The most offers a hunt keeps. */
export const MAX_OFFERS = 12
/** The highest confidence an offer without a checked link may have. */
export const UNLINKED_CONFIDENCE = 40
/**
 * Low effort for every call: a searching call's thinking shares maxTokens with its searches and
 * its report, so long thinking would cut the report short. The searches cost the money.
 */
const EFFORT = 'low'
/** The most sources the structuring call is shown, to keep its prompt short. */
const MAX_SOURCES = 80
/** The most avoided hosts the searches are told to skip. */
const MAX_BLOCKED = 20
/** Stop reasons of a search that ended before it was done: no tokens left, or a pause not resumed. */
const CUT_OFF: ReadonlySet<string> = new Set(['max_tokens', 'pause_turn'])
/** How many of a hunt's calls run at once: the angles after the first, and the page checks. */
const AT_ONCE = 3
/** Said once in the why of a find whose page check ran and did not confirm it (#1431). */
export const UNCONFIRMED = 'The hunt could not confirm it on its own page.'

/** `xs` in waves of AT_ONCE, in order. */
const wavesOf = <T>(xs: readonly T[]): T[][] =>
  Array.from({ length: Math.ceil(xs.length / AT_ONCE) }, (_, i) =>
    xs.slice(i * AT_ONCE, (i + 1) * AT_ONCE),
  )

/**
 * Runs each wave's calls together, a wave only once the one before has settled, and hands `take`
 * each call's result in the wave's order, with its item (#1431). `take` answers false to start no
 * later wave, and may throw to end the hunt.
 */
async function inWaves<T, R>(
  waves: readonly (readonly T[])[],
  run: (item: T) => Promise<R>,
  take: (item: T, result: PromiseSettledResult<R>) => boolean,
): Promise<void> {
  for (const wave of waves) {
    const results = await Promise.allSettled(wave.map((item) => run(item)))
    let go = true
    for (const [i, result] of results.entries()) {
      const item = wave[i]
      if (item !== undefined && !take(item, result)) go = false
    }
    if (!go) return
  }
}

/** How long the structuring call waits before its one retry (FR-4). */
export const STRUCTURE_RETRY_MS = 5_000
/** Codes of a moment that the structuring call tries once more: Claude out of reach or busy. */
const MOMENTARY: ReadonlySet<string> = new Set(['ai_unavailable', 'ai_rate_limited'])

/** Waits `ms`, or less when the signal aborts first; never rejects. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
  })
}

/**
 * Runs the structuring call, and once more after STRUCTURE_RETRY_MS when Claude was out of reach
 * or busy (FR-4). It runs after every search is paid, and the job requeues a hunt that fails of
 * the moment, which would pay every search again. A cap, a refusal or a reply that didn't parse
 * would fail the same way again, so those go up at once, as does a run that core is stopping.
 */
async function onceMore<R>(call: () => Promise<R>, ctx: PluginContext): Promise<R> {
  try {
    return await call()
  } catch (err) {
    if (!(err instanceof ActionError) || !MOMENTARY.has(err.code)) throw err
    ctx.log.warn({ code: err.code }, 'the structuring call failed; trying it once more')
    await pause(STRUCTURE_RETRY_MS, ctx.signal)
    if (ctx.signal.aborted) throw err
    return await call()
  }
}

// What the structuring call writes. Loose on purpose (structured outputs only describe limits):
// the code below checks and clamps every value.
const FoundDiscount = z.object({
  layer: DiscountLayer,
  label: z.string().describe('What it is, in a few words, such as "35% off a first autoship".'),
  amount: z.number().nullable().describe('What it takes off, in the main unit, when an amount.'),
  pct: z.number().nullable().describe('What it takes off, as a percent, when a percent.'),
  cap: z.number().nullable().describe('The most it takes off, in the main unit.'),
  minOrder: z.number().nullable().describe('The smallest order it works on, in the main unit.'),
  firstOrder: z.boolean().describe('Only on a first order, or a first subscription order, there.'),
  newCustomer: z.boolean().describe('Only for a new customer of the store.'),
  channel: z.enum(DISCOUNT_CHANNELS),
  when: z.enum(DISCOUNT_WHEN),
  expiresOn: z.string().nullable().describe('The last day it works, YYYY-MM-DD, or null.'),
  source: z.string().nullable().describe('The page it is on, from the sources, or null.'),
})
type FoundDiscount = z.infer<typeof FoundDiscount>

const Found = z.object({
  kind: OfferKind,
  condition: Condition.describe(
    'new, open_box, refurbished or used, as the notes say; new when they say nothing.',
  ),
  title: z.string(),
  store: z.string().describe('The store or site, such as Walmart or costco.com.'),
  url: z.string().nullable().describe("The product's page from the sources, or null."),
  currency: z.string().describe('The ISO currency code of every amount, such as USD.'),
  price: z.number().describe('The pack price before any coupon, in the main unit, such as 23.99.'),
  shipping: z.number().nullable().describe('Delivery, fees and tip; 0 when free, null unknown.'),
  freeShipMin: z
    .number()
    .nullable()
    .describe('The order total from which delivery is free there, when the notes say; else null.'),
  freeShipWith: z
    .string()
    .nullable()
    .describe('A membership that makes delivery free there, when the notes say; else null.'),
  coupon: z.string().nullable().describe('Its discounts in a few words, or null.'),
  discounts: z.array(FoundDiscount).describe('Each discount the notes give for it.'),
  priceIncludesCoupon: z
    .boolean()
    .describe('The price above already has its checkout discounts taken off.'),
  size: z.string().nullable().describe('The pack size as listed, such as "24 oz".'),
  quality: Quality,
  why: z.string(),
  confidence: z.number().describe('0 to 100.'),
})
type Found = z.infer<typeof Found>

const Structured = z.object({
  summary: z.string(),
  product: z
    .object({ name: z.string(), brand: z.string().nullable(), size: z.string().nullable() })
    .nullable(),
  offers: z.array(Found),
})

/** The structuring call's output format as JSON, which core counts in its prompt (budget.ts). */
export const STRUCTURE_SCHEMA_CHARS = JSON.stringify(z.toJSONSchema(Structured)).length

const norm = (s: string): string => s.trim().toLowerCase().replace(/\s+/g, ' ')
const text = (s: string | null): string | null => {
  const t = s?.trim() ?? ''
  return t === '' ? null : t
}

/**
 * Text from the structuring call with every link taken out: it read page text, and Telegram turns
 * a bare url or a site with a path into a link no check has seen. An offer's only link is its
 * checked `url`.
 */
export const noLinks = (s: string): string =>
  s
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, '')
    .replace(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)+\/\S*/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim()

/** The verbs the model puts after "the owner", as they follow "you". */
const AS_YOU: Readonly<Record<string, string>> = {
  is: 'are',
  was: 'were',
  has: 'have',
  does: 'do',
  pays: 'pay',
  buys: 'buy',
  gets: 'get',
  saves: 'save',
  needs: 'need',
  uses: 'use',
}
const THE_OWNER = new RegExp(
  `\\b(t)he owner\\b(?:(['’]s)\\b|\\s+(${Object.keys(AS_YOU).join('|')})(?=\\b|n['’]t))?`,
  'gi',
)

/** Text the owner reads, with "the owner" as "you" (#1160): the model may still write about them. */
export const toYou = (s: string): string =>
  s.replace(THE_OWNER, (_m, t: string, own?: string, verb?: string) => {
    const you = t === 'T' ? 'You' : 'you'
    if (own !== undefined) return `${you}r`
    return verb === undefined ? you : `${you} ${AS_YOU[verb.toLowerCase()] ?? verb}`
  })

/** The hosts among what the owner avoids: "walmart.com", or a link's host. */
const avoidHosts = (avoid: readonly string[]): string[] => [
  ...new Set(
    avoid.flatMap((a) => {
      const t = norm(a).replace(/^www\./, '')
      const host = isHost(t) ? t : hostOf(a)
      return host === null ? [] : [host]
    }),
  ),
]

/** Whether `host` is `site` or one of its subdomains. */
const within = (host: string, site: string): boolean => host === site || host.endsWith(`.${site}`)

/** The most discounts one find keeps. */
const MAX_DISCOUNTS = 8
/** The longest label a discount keeps. */
const MAX_LABEL_CHARS = 80
/** Money back later is never taken at checkout, whatever the notes said. */
const LATER_LAYERS: ReadonlySet<string> = new Set(['rebate_app', 'cashback_portal'])

/**
 * A find's discounts, each value checked and clamped (#1187): amounts in the find's currency and
 * above 0, a percent between 0 and 100, a real day, and a source only on a site the searches
 * returned. Page text only ever fills these fields.
 */
const readDiscounts = (
  ds: readonly FoundDiscount[],
  currency: string,
  seen: readonly string[],
): DiscountRead[] =>
  ds.slice(0, MAX_DISCOUNTS).flatMap((d) => {
    const label = noLinks(d.label).slice(0, MAX_LABEL_CHARS)
    if (label === '') return []
    const money = (n: number | null): Money | null =>
      n === null || !Number.isFinite(n) || n <= 0 ? null : { minor: toMinor(n, currency), currency }
    const pct = d.pct !== null && Number.isFinite(d.pct) && d.pct > 0 && d.pct < 100 ? d.pct : null
    const day = d.expiresOn !== null && /^\d{4}-\d{2}-\d{2}$/.test(d.expiresOn) ? d.expiresOn : null
    const source = d.source === null ? null : cleanUrl(d.source)
    const host = source === null ? null : hostOf(source)
    return [
      {
        layer: d.layer,
        label,
        amount: money(d.amount),
        pct,
        cap: money(d.cap),
        minOrder: money(d.minOrder),
        firstOrder: d.firstOrder,
        newCustomer: d.newCustomer,
        channel: d.channel,
        when: LATER_LAYERS.has(d.layer) && d.when === 'checkout' ? 'after_purchase' : d.when,
        expiresOn: day !== null && !Number.isNaN(Date.parse(day)) ? day : null,
        source: host !== null && seen.some((s) => within(host, s)) ? source : null,
      },
    ]
  })

interface Rules {
  generics: boolean
  /** The hosts the searches returned: a link elsewhere was not seen. */
  seen: readonly string[]
  avoidHosts: readonly string[]
  avoidStores: ReadonlySet<string>
  wrong: ReadonlySet<string>
  /** The stores the profile says the owner never ordered from, as store keys. */
  newAt: ReadonlySet<string>
  /** The stores the owner said they have ordered from, as store keys. */
  orderedAt: ReadonlySet<string>
  /** Today, the owner's day, so an ended discount doesn't count. */
  day: string
  /** The profile's stores by store key, for their delivery rules (#1165). */
  stores: ReadonlyMap<string, ShopStore>
  /** The memberships the owner holds, lowercased. */
  memberships: readonly string[]
}

/** Whether a membership the notes name is one the owner holds ("Prime" and "Amazon Prime"). */
const holds = (memberships: readonly string[], named: string | null): boolean => {
  const n = norm(named ?? '')
  return n.length >= 3 && memberships.some((m) => m.length >= 3 && (n.includes(m) || m.includes(n)))
}

/** One find as an offer draft, or null when it can't be trusted or the owner ruled it out. */
const toDraft = (f: Found, rules: Rules): OfferDraft | null => {
  // A store written as a site must be one the searches returned: page text could name any.
  const storeSite = norm(f.store)
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
  if (isHost(storeSite) && !rules.seen.some((s) => within(storeSite, s))) return null
  const title = noLinks(f.title)
  const store = noLinks(f.store) || storeSite
  const currency = f.currency.trim().toUpperCase()
  if (title === '' || store === '' || !/^[A-Z]{3}$/.test(currency)) return null
  if (!Number.isFinite(f.price) || f.price <= 0) return null
  if (f.kind === 'generic' && !rules.generics) return null
  if (rules.avoidStores.has(storeKey(store))) return null
  if (rules.wrong.has(norm(`${store}: ${title}`))) return null
  const url = f.url === null ? null : cleanUrl(f.url)
  const host = url === null ? null : hostOf(url)
  if (host !== null && rules.avoidHosts.some((a) => within(host, a))) return null
  const linked = host !== null && rules.seen.some((s) => within(host, s))

  const price: Money = { minor: toMinor(f.price, currency), currency }
  const amount = (n: number | null): Money | null =>
    n === null || !Number.isFinite(n) || n < 0 ? null : { minor: toMinor(n, currency), currency }
  // The stack (#1187), by the store's rules and the profile: first for what the items cost at
  // checkout, which the free-delivery minimum counts against, then with the delivery that gives.
  const key = storeKey(store)
  const profile = {
    newHere: rules.newAt.has(key),
    orderedHere: rules.orderedAt.has(key),
    day: rules.day,
  }
  const offer = {
    store,
    price,
    shipping: null,
    priceIncludes: f.priceIncludesCoupon,
    discounts: readDiscounts(f.discounts, currency, rules.seen),
  }
  const items = stackOffer(offer, profile, price.minor)
  // Delivery by the store's rules (#1165): the profile's minimum and fee, else a minimum the
  // notes gave; nothing guessed.
  const known = rules.stores.get(key)
  const profileMin = known?.freeDeliveryMin?.currency === currency ? known.freeDeliveryMin : null
  const notesMin = amount(f.freeShipMin)
  const rule = {
    min: profileMin ?? (notesMin !== null && notesMin.minor > 0 ? notesMin : null),
    fee: known?.delivery ?? null,
    memberFree: holds(rules.memberships, f.freeShipWith),
  }
  const { shipping, shortOfFree } = deliveryFor(items.today, amount(f.shipping), rule)
  const stack = stackOffer({ ...offer, shipping }, profile, price.minor)
  // The next order's delivery by its own items: without a first-order discount it may clear the
  // free-delivery minimum the first order missed.
  const nextShipping =
    items.repeat === null ? null : deliveryFor(items.repeat, amount(f.shipping), rule).shipping
  const nextMinor =
    items.repeat === null
      ? null
      : items.repeat.minor + (nextShipping?.currency === currency ? nextShipping.minor : 0)
  const repeat: Money | null =
    nextMinor === null || nextMinor === stack.today.minor ? null : { minor: nextMinor, currency }
  const coupon = text(f.coupon === null ? null : noLinks(f.coupon))
  const sure = Number.isFinite(f.confidence) ? Math.round(f.confidence) : 0
  const confidence = Math.min(Math.max(sure, 0), linked ? 100 : UNLINKED_CONFIDENCE)
  const off = price.minor - items.today.minor
  return {
    kind: f.kind,
    title,
    store,
    url: linked ? url : null,
    price,
    shipping,
    shortOfFree,
    // Said, so nobody takes it off again.
    coupon: coupon !== null && f.priceIncludesCoupon ? `${coupon} (already in the price)` : coupon,
    couponMinor: off > 0 ? off : null,
    discounts: stack.discounts,
    after: stack.after,
    repeat,
    size: text(f.size),
    quality: f.quality,
    condition: f.condition,
    why: toYou(noLinks(f.why)),
    confidence,
  }
}

/** A line of the page check: the find's number, then what its page showed. */
const CHECK_LINE = /^[\s*-]*CHECK\s*\|\s*(\d+)\s*\|(.*)$/gim
/** The longest pack size a page check may give. */
const MAX_SIZE_CHARS = 60
/**
 * A page's price this far from the search's is a misread, or a page that says what it likes: the
 * find stays as the search found it, unchecked.
 */
const MIN_PAGE_RATIO = 0.5
const MAX_PAGE_RATIO = 2

/**
 * An amount as a page writes it, in the main unit: the last of a comma and a point is the decimal
 * mark when both are there ("1.299,00" and "1,299.00" are 1299); a comma alone groups thousands
 * before three digits ("1,299") and is the decimal mark before one or two ("12,99" is 12.99).
 * Null when it reads as neither.
 */
export const pageAmount = (s: string): number | null => {
  const raw = /\d[\d.,]*/.exec(s)?.[0]?.replace(/[.,]+$/, '') ?? ''
  const dot = raw.lastIndexOf('.')
  const comma = raw.lastIndexOf(',')
  let plain = raw
  if (dot >= 0 && comma >= 0) {
    const mark = dot > comma ? '.' : ','
    plain = raw
      .split(mark === '.' ? ',' : '.')
      .join('')
      .replace(mark, '.')
  } else if (comma >= 0) {
    plain = /^\d{1,3}(?:,\d{3})+$/.test(raw)
      ? raw.replace(/,/g, '')
      : /^\d+,\d{1,2}$/.test(raw)
        ? raw.replace(',', '.')
        : ''
  } else if (/^\d{1,3}(?:\.\d{3}){2,}$/.test(raw)) {
    plain = raw.replace(/\./g, '')
  }
  const n = plain === '' ? NaN : Number(plain)
  return Number.isFinite(n) && n > 0 ? n : null
}

/** What one page showed: its price in the main unit (with its currency when it gave one). */
interface PageSaw {
  price: number | null
  currency: string | null
  size: string | null
  /** yes, no or unknown. */
  stock: string
  /** same or other; anything else is unknown. */
  product: string
  /** The condition the page shows (#1431), from set words only; null when unknown. */
  condition: Condition | null
}

const firstWord = (s: string): string => /^[a-z]+/i.exec(s.trim())?.[0]?.toLowerCase() ?? ''

/**
 * A page's condition from set words only (#1431): open box; refurbished, renewed, restored,
 * reconditioned or certified; used, pre-owned or second-hand; new. Anything else is unknown, "like
 * new" too, so the find keeps what the search said.
 */
export const pageCondition = (s: string): Condition | null => {
  const t = s.trim().toLowerCase()
  if (/\bopen[\s-]?box\b/.test(t)) return 'open_box'
  if (/\b(?:refurb|renew|restor|recondition|certified)/.test(t)) return 'refurbished'
  if (/\b(?:used|pre-?owned|second[\s-]?hand)\b/.test(t)) return 'used'
  if (/^(?:brand\s+)?new\b/.test(t)) return 'new'
  return null
}

/** The page check's lines by find number; a page that would not open has none. */
export const readChecks = (reply: string): Map<number, PageSaw> => {
  const saw = new Map<number, PageSaw>()
  for (const m of reply.matchAll(CHECK_LINE)) {
    const n = Number(m[1])
    const fields = (m[2] ?? '').split('|').map((s) => s.trim())
    if (fields.length < 4 || saw.has(n)) continue
    const [priceText = '', sizeText = '', stock = '', product = '', condition = ''] = fields
    const size = noLinks(sizeText).slice(0, MAX_SIZE_CHARS)
    saw.set(n, {
      price: pageAmount(priceText),
      currency: /\b[A-Z]{3}\b/.exec(priceText)?.[0] ?? null,
      size: size === '' || /^unknown$/i.test(size) ? null : size,
      stock: firstWord(stock),
      product: firstWord(product),
      condition: pageCondition(condition),
    })
  }
  return saw
}

/** One find as it came from the structuring call, and its draft. */
interface Kept {
  found: Found
  draft: OfferDraft
}

/** Its why with UNCONFIRMED once at the end. */
const unconfirmed = (d: OfferDraft): OfferDraft =>
  d.why.includes(UNCONFIRMED) ? d : { ...d, why: `${d.why.trim()} ${UNCONFIRMED}`.trim() }

/**
 * The top finds, after one check of their own pages (#1167), each page by the find it is: a
 * page's price wins over the search's, and its condition over the notes' (#1431), a find out of
 * stock or that turned out to be another product drops out, and a page that would not open, or a
 * price far from the search's, leaves its find as it was, unchecked, saying so in its why when its
 * check ran (`tried`). Answers the finds and what it did.
 */
function applyChecks(
  kept: readonly Kept[],
  saw: ReadonlyMap<number, PageSaw>,
  tried: ReadonlySet<number>,
  rules: Rules,
  at: string,
): { finds: OfferDraft[]; changed: number; dropped: number } {
  const out = new Map<number, OfferDraft | null>()
  let changed = 0
  for (const [idx, page] of saw) {
    const k = kept[idx]
    if (k === undefined) continue
    if (page.product === 'other' || page.stock === 'no') {
      out.set(idx, null)
      continue
    }
    const { found, draft } = k
    if (page.product !== 'same' || page.price === null) continue
    if (page.currency !== null && page.currency !== draft.price.currency) continue
    const minor = toMinor(page.price, draft.price.currency)
    const ratio = minor / draft.price.minor
    if (ratio < MIN_PAGE_RATIO || ratio > MAX_PAGE_RATIO) continue
    const size = page.size ?? draft.size
    const moved = minor !== draft.price.minor
    // The page's price is before any coupon, so a coupon comes off it again.
    const again =
      moved || size !== draft.size
        ? toDraft(
            {
              ...found,
              currency: draft.price.currency,
              price: page.price,
              size,
              priceIncludesCoupon: moved ? false : found.priceIncludesCoupon,
            },
            rules,
          )
        : draft
    if (again === null) continue
    if (moved) changed++
    const condition = page.condition ?? again.condition
    out.set(idx, { ...again, checkedAt: at, ...(condition === undefined ? {} : { condition }) })
  }
  const finds = kept.flatMap(({ draft }, idx) => {
    const now = out.get(idx)
    if (now === null) return []
    if (now !== undefined) return [now]
    return [tried.has(idx) ? unconfirmed(draft) : draft]
  })
  return { finds, changed, dropped: [...out.values()].filter((d) => d === null).length }
}

/**
 * "Checked on the stores' own pages: 1 price changed, 2 finds dropped out (...). 1 find left out:
 * priced far below the rest and not confirmed on its own page."
 */
const checkedWords = (changed: number, dropped: number, leftOut: number): string => {
  const parts = [
    changed > 0 ? `${String(changed)} ${changed === 1 ? 'price' : 'prices'} changed` : null,
    dropped > 0
      ? `${String(dropped)} ${dropped === 1 ? 'find' : 'finds'} dropped out (out of stock or another product)`
      : null,
  ].filter((p) => p !== null)
  const checked =
    parts.length === 0 ? '' : ` Checked on the stores' own pages: ${parts.join(', ')}.`
  const out =
    leftOut === 0
      ? ''
      : ` ${String(leftOut)} ${leftOut === 1 ? 'find' : 'finds'} left out: priced far below the rest and not confirmed on ${leftOut === 1 ? 'its' : 'their'} own page.`
  return `${checked}${out}`
}

/**
 * Hunts the web for the request: one call per angle, then one that makes the offers, then one per
 * top find that opens its own page.
 */
export async function runHunt(req: HuntRequest, ctx: PluginContext): Promise<HuntOutcome> {
  const plan = PLANS[req.depth]
  const avoided = avoidHosts(req.avoid)
  const blocked = avoided.slice(0, MAX_BLOCKED)
  const notes: { angle: Angle; text: string }[] = []
  const sources = new Set<string>()
  let searches = 0
  let costUsd = 0
  const count = (reply: AiReply): void => {
    searches += reply.web?.searches ?? 0
    costUsd += reply.usd
  }
  /** The angles whose search ran, even when it was cut off. */
  const ran = new Set<Angle>()

  /** What the hunt missed, in words. */
  const gaps: string[] = []
  const angles = anglesFor(req.depth, req.generics)
  /** Why angles did not run: each refusal's words, the first said. */
  const refused: string[] = []
  const search = async (angle: Angle): Promise<AiReply> =>
    ctx.ai.ask({
      model: plan.model,
      effort: EFFORT,
      maxTokens: plan.maxTokens,
      system: SEARCH_SYSTEM,
      messages: [{ role: 'user', content: searchPrompt(req, angle) }],
      web: {
        maxSearches: plan.searches,
        ...(plan.fetches > 0 ? { maxFetches: plan.fetches } : {}),
        ...(blocked.length > 0 ? { blockedDomains: blocked } : {}),
      },
    })
  // The first angle (other stores) alone, then the rest three at a time (#1431), each reply taken
  // in the angles' order.
  await inWaves([angles.slice(0, 1), ...wavesOf(angles.slice(1))], search, (angle, result) => {
    if (result.status === 'rejected') {
      const err: unknown = result.reason
      // A cap or a missing key on the first call fails the hunt; later, keep what was found.
      if (angle === angles[0] || !(err instanceof ActionError)) throw err
      ctx.log.warn({ angle, code: err.code }, 'a hunt angle failed; keeping what was found')
      refused.push(err.message)
      return false
    }
    const reply = result.value
    count(reply)
    ran.add(angle)
    if (CUT_OFF.has(reply.stopReason)) {
      ctx.log.warn({ angle, stop: reply.stopReason }, 'a hunt angle was cut off')
      gaps.push(`the ${angle} search was cut off`)
    }
    for (const s of reply.web?.sources ?? []) sources.add(s.url)
    if (reply.text.trim() !== '') notes.push({ angle, text: reply.text })
    return true
  })
  const [why] = refused
  if (why !== undefined) {
    const missed = angles.filter((a) => !ran.has(a))
    gaps.push(
      `the ${andWords(missed)} ${missed.length === 1 ? 'search' : 'searches'} did not run (${why})`,
    )
  }
  const partial = gaps.length === 0 ? '' : ` This hunt is partial: ${gaps.join('; ')}.`
  const coupons = ran.has('coupons')
  if (notes.length === 0) {
    const summary = `The hunt found nothing it could check.${partial}`
    const checks = { coupons, pages: 0, leftOut: 0 }
    return { summary, offers: [], product: null, searches, costUsd, checks }
  }

  // The links the notes give first: they are the finds' own, and with seven angles the later
  // angles' links would otherwise fall past the cut (#1431).
  const said = notes.map((n) => n.text).join('\n')
  const linked = [...sources].filter((u) => said.includes(u))
  const rest = [...sources].filter((u) => !said.includes(u))
  const content = structurePrompt(req, notes, [...linked, ...rest].slice(0, MAX_SOURCES))
  const reply = await onceMore(
    () =>
      ctx.ai.askJson(Structured, {
        model: plan.structureModel,
        effort: EFFORT,
        maxTokens: plan.structureMaxTokens,
        system: STRUCTURE_SYSTEM,
        messages: [{ role: 'user', content }],
      }),
    ctx,
  )
  count(reply)

  const rules: Rules = {
    generics: req.generics,
    seen: [...new Set([...sources].flatMap((u) => hostOf(u) ?? []))],
    avoidHosts: avoided,
    avoidStores: new Set(req.avoid.map(storeKey).filter((k) => k !== '')),
    wrong: new Set(req.wrong.map(norm)),
    newAt: new Set(
      req.shopping.stores.filter((s) => s.ordered === false).map((s) => storeKey(s.name)),
    ),
    orderedAt: new Set(req.shopping.orderedAt.map(storeKey)),
    day: ctx.dayOf(),
    stores: new Map(req.shopping.stores.map((s) => [storeKey(s.name), s])),
    memberships: req.shopping.memberships.map(norm),
  }
  const kept: Kept[] = []
  const keys = new Set<string>()
  for (const found of reply.output.offers) {
    const draft = toDraft(found, rules)
    if (draft === null) continue
    // The same find from two angles counts once.
    const key = norm(`${draft.store}|${draft.title}|${String(draft.price.minor)}`)
    if (keys.has(key)) continue
    keys.add(key)
    kept.push({ found, draft })
    if (kept.length === MAX_OFFERS) break
  }

  const checked = await checkPages(kept, req, rules, ctx)
  for (const r of checked.replies) count(r)
  // Too good to be true (#1431): far under the rest and no page confirmed it.
  const sifted = farBelow(checked.finds, req.baseline)
  if (sifted.leftOut > 0) {
    ctx.log.info({ leftOut: sifted.leftOut }, 'a hunt left out finds priced far below the rest')
  }

  const p = reply.output.product
  const name = p?.name.trim() ?? ''
  const words = checkedWords(checked.changed, checked.dropped, sifted.leftOut)
  return {
    summary: `${toYou(noLinks(reply.output.summary))}${words}${partial}`.trim(),
    offers: sifted.finds,
    product: p === null || name === '' ? null : { name, brand: text(p.brand), size: text(p.size) },
    searches,
    costUsd,
    checks: { coupons, pages: checked.pages, leftOut: sifted.leftOut },
  }
}

/**
 * Opens the top linked finds' own pages, by a first ranking against the baseline, one call per
 * find with web fetch only, one page, limited to that find's site (#1167), three at a time
 * (#1431). Only that call's own line counts, and only when the page really opened on that site:
 * one page never speaks for another find. The AI caps can stop it like any call: the finds not
 * yet checked then stay as the searches found them, unchecked.
 */
async function checkPages(
  kept: readonly Kept[],
  req: HuntRequest,
  rules: Rules,
  ctx: PluginContext,
): Promise<{
  finds: OfferDraft[]
  replies: AiReply[]
  pages: number
  changed: number
  dropped: number
}> {
  const { check } = PLANS[req.depth]
  // The ids say each draft's place, so the ranking leads back to it.
  let n = 0
  const ranked = rankOffers(
    req.id,
    req.baseline,
    kept.map((k) => k.draft),
    '',
    () => String(n++),
  )
  const top = ranked
    .flatMap((o) => {
      const idx = Number(o.id)
      const draft = kept[idx]?.draft
      const url = draft?.url ?? null
      const host = url === null || url.length > MAX_CHECK_URL ? null : hostOf(url)
      return draft === undefined || url === null || host === null ? [] : [{ idx, host, draft, url }]
    })
    .slice(0, check.pages)
  const replies: AiReply[] = []
  /** What each opened page showed, by the find's place. */
  const saw = new Map<number, PageSaw>()
  /** The finds whose check ran, opened or not. */
  const tried = new Set<number>()
  let opened = 0
  const open = async ({ host, draft, url }: (typeof top)[number]): Promise<AiReply> =>
    ctx.ai.ask({
      model: check.model,
      effort: EFFORT,
      maxTokens: check.maxTokens,
      system: CHECK_SYSTEM,
      messages: [{ role: 'user', content: checkPrompt([{ ...draft, url }]) }],
      web: { maxSearches: 0, maxFetches: 1, allowedDomains: [host] },
    })
  await inWaves(wavesOf(top), open, ({ idx, host }, result) => {
    if (result.status === 'rejected') {
      const err: unknown = result.reason
      if (!(err instanceof ActionError)) throw err
      ctx.log.warn(
        { code: err.code, left: top.length - replies.length },
        'a page check did not run',
      )
      return false
    }
    const reply = result.value
    replies.push(reply)
    tried.add(idx)
    // A page that never opened on the find's own site says nothing for it.
    const own = (reply.web?.sources ?? []).some((s) => {
      const h = hostOf(s.url)
      return h !== null && within(h, host)
    })
    if (!own) return true
    opened++
    const page = readChecks(reply.text).get(1)
    if (page !== undefined) saw.set(idx, page)
    return true
  })
  const done = applyChecks(kept, saw, tried, rules, ctx.now().toISOString())
  ctx.log.info(
    { pages: opened, read: saw.size, changed: done.changed, dropped: done.dropped },
    'a hunt checked its top finds',
  )
  return { ...done, replies, pages: opened }
}
