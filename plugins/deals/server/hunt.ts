// The hunt itself (search lane): Claude with web search, one short call per angle (plan.ts), then
// one call that turns the findings into offers. Web pages are untrusted: nothing in them is an
// instruction, and an offer's link must be one the search really returned.
import { ActionError, type AiReply, type PluginContext } from '@silas/sdk'
import { z } from 'zod'
import { OfferKind, Quality, type Money } from '../contract.ts'
import { cleanUrl, hostOf } from './links.ts'
import { toMinor } from './money.ts'
import { anglesFor, PLANS, type Angle } from './plan.ts'
import { SEARCH_SYSTEM, searchPrompt, STRUCTURE_SYSTEM, structurePrompt } from './prompts.ts'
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

// What the structuring call writes. Loose on purpose (structured outputs only describe limits):
// the code below checks and clamps every value.
const Found = z.object({
  kind: OfferKind,
  title: z.string(),
  store: z.string().describe('The store or site, such as Walmart or costco.com.'),
  url: z.string().nullable().describe("The product's page from the sources, or null."),
  currency: z.string().describe('The ISO currency code of every amount, such as USD.'),
  price: z.number().describe('The pack price before any coupon, in the main unit, such as 23.99.'),
  shipping: z.number().nullable().describe('Delivery, fees and tip; 0 when free, null unknown.'),
  coupon: z.string().nullable(),
  couponOff: z.number().nullable().describe('What the coupon takes off, in the main unit.'),
  couponPct: z.number().nullable().describe('What the coupon takes off, as a percent.'),
  couponMin: z.number().nullable().describe('The smallest order it works on, in the main unit.'),
  couponCap: z.number().nullable().describe('The most it takes off, in the main unit.'),
  couponFirstOrder: z.boolean().describe('It is for a first order or a new customer only.'),
  priceIncludesCoupon: z.boolean().describe('The price above already has it taken off.'),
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

const norm = (s: string): string => s.trim().toLowerCase().replace(/\s+/g, ' ')
const text = (s: string | null): string | null => {
  const t = s?.trim() ?? ''
  return t === '' ? null : t
}
const isHost = (s: string): boolean => /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(s)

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

/** "Walmart", "walmart.com" and "www.walmart.com" all to "walmart", for matching stores. */
const storeKey = (s: string): string => {
  const t = norm(s)
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
  return (isHost(t) ? (t.split('.')[0] ?? '') : t).replace(/[^a-z0-9]/g, '')
}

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

/**
 * What a find's coupon takes off its price, in minor units (#1186), or null when it takes nothing
 * off: the price has it off already, the order is under its minimum, or it is for a first order,
 * which the owner's may not be. The offer still shows the coupon.
 */
const couponMinor = (f: Found, price: Money): number | null => {
  if (f.priceIncludesCoupon || f.couponFirstOrder) return null
  const minor = (n: number | null): number | null =>
    n === null || n <= 0 ? null : toMinor(n, price.currency)
  if ((minor(f.couponMin) ?? 0) > price.minor) return null
  const pct = f.couponPct !== null && f.couponPct > 0 && f.couponPct < 100 ? f.couponPct : null
  const off = minor(f.couponOff) ?? (pct === null ? null : Math.round((price.minor * pct) / 100))
  return off === null ? null : Math.min(off, minor(f.couponCap) ?? off, price.minor)
}

interface Rules {
  generics: boolean
  /** The hosts the searches returned: a link elsewhere was not seen. */
  seen: readonly string[]
  avoidHosts: readonly string[]
  avoidStores: ReadonlySet<string>
  wrong: ReadonlySet<string>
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
  const shipping =
    f.shipping === null || !Number.isFinite(f.shipping) || f.shipping < 0
      ? null
      : { minor: toMinor(f.shipping, currency), currency }
  const coupon = text(f.coupon === null ? null : noLinks(f.coupon))
  const sure = Number.isFinite(f.confidence) ? Math.round(f.confidence) : 0
  const confidence = Math.min(Math.max(sure, 0), linked ? 100 : UNLINKED_CONFIDENCE)
  return {
    kind: f.kind,
    title,
    store,
    url: linked ? url : null,
    price,
    shipping,
    // Said, so nobody takes it off again.
    coupon: coupon !== null && f.priceIncludesCoupon ? `${coupon} (already in the price)` : coupon,
    couponMinor: couponMinor(f, price),
    size: text(f.size),
    quality: f.quality,
    why: toYou(noLinks(f.why)),
    confidence,
  }
}

/** Hunts the web for the request: one call per angle, then one that makes the offers. */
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

  /** What the hunt missed, in words. */
  const gaps: string[] = []
  for (const [i, angle] of anglesFor(req.depth, req.generics).entries()) {
    let reply: AiReply
    try {
      reply = await ctx.ai.ask({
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
    } catch (err) {
      // A cap or a missing key on the first call fails the hunt; later, keep what was found.
      if (i === 0 || !(err instanceof ActionError)) throw err
      ctx.log.warn({ angle, code: err.code }, 'a hunt angle failed; keeping what was found')
      gaps.push(`the ${angle} search and any after it did not run (${err.message})`)
      break
    }
    count(reply)
    if (CUT_OFF.has(reply.stopReason)) {
      ctx.log.warn({ angle, stop: reply.stopReason }, 'a hunt angle was cut off')
      gaps.push(`the ${angle} search was cut off`)
    }
    for (const s of reply.web?.sources ?? []) sources.add(s.url)
    if (reply.text.trim() !== '') notes.push({ angle, text: reply.text })
  }
  const partial = gaps.length === 0 ? '' : ` This hunt is partial: ${gaps.join('; ')}.`
  if (notes.length === 0) {
    const summary = `The hunt found nothing it could check.${partial}`
    return { summary, offers: [], product: null, searches, costUsd }
  }

  const reply = await ctx.ai.askJson(Structured, {
    model: plan.structureModel,
    effort: EFFORT,
    maxTokens: plan.structureMaxTokens,
    system: STRUCTURE_SYSTEM,
    messages: [
      { role: 'user', content: structurePrompt(req, notes, [...sources].slice(0, MAX_SOURCES)) },
    ],
  })
  count(reply)

  const rules: Rules = {
    generics: req.generics,
    seen: [...new Set([...sources].flatMap((u) => hostOf(u) ?? []))],
    avoidHosts: avoided,
    avoidStores: new Set(req.avoid.map(storeKey).filter((k) => k !== '')),
    wrong: new Set(req.wrong.map(norm)),
  }
  const offers: OfferDraft[] = []
  const kept = new Set<string>()
  for (const found of reply.output.offers) {
    const draft = toDraft(found, rules)
    if (draft === null) continue
    // The same find from two angles counts once.
    const key = norm(`${draft.store}|${draft.title}|${String(draft.price.minor)}`)
    if (kept.has(key)) continue
    kept.add(key)
    offers.push(draft)
    if (offers.length === MAX_OFFERS) break
  }

  const p = reply.output.product
  const name = p?.name.trim() ?? ''
  return {
    summary: `${toYou(noLinks(reply.output.summary))}${partial}`.trim(),
    offers,
    product: p === null || name === '' ? null : { name, brand: text(p.brand), size: text(p.size) },
    searches,
    costUsd,
  }
}
