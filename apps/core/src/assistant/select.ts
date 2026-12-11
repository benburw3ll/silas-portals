// Which portals a message touches (#140, ADR-0023), so it carries only their tools, and later
// their portal masters (#143, #144). Deterministic first: the portals' names and keywords, read
// through one typo, and terms from the owner's data (room or habit names), matched exactly and
// never an everyday word (#1116), in what the owner typed or, when that names none, in the
// message they replied to. A term of a portal that only knows about things (a product's name) is
// a hint: it loads that portal only when the message names no other; beside a named portal it
// loads nothing, and the portal stays in reach through tool search (#1388, ADR-0063). A message
// that names none follows the chat's last turn and what a portal sent (an alert), each when
// under 10 minutes ago. Only a message with neither gets one small Haiku call, charged to
// core:assistant as the feature "route". Every doubt sends all portals, as before: a missing tool
// costs more than a few extra ones. Since ADR-0058 such a turn keeps the tools of the few portals
// it points at loaded (`kept`) and sends the rest deferred, for Claude to find by search.
//
// Picked once per message, before the first round, and never changed inside the tool loop. Logs
// carry portal ids and the reason; the message and the owner's terms stay out of them.
import { ActionError, type AiModel } from '@silas/sdk'
import { z } from 'zod'
import { abortable } from '../abort.ts'
import type { EventBus } from '../events/bus.ts'
import type { Logger } from '../log.ts'
import type { PluginHost } from '../plugins/host.ts'
import { DEFAULT_MODEL, type AiService } from '../ai/service.ts'
import { COMMON_WORDS } from './common-words.ts'

/** More portals than this matching a message sends them all. */
export const MAX_PORTALS = 4
/** The last turn's portals stay with a follow-up this long after it. */
export const RECENT_MS = 10 * 60_000
/** Words this long or longer match through one typo ("ligfhts" is "lights"). */
export const FUZZY_MIN = 5
/** The router: the cheapest model, a short answer, and its own feature in the ledger. */
export const ROUTER_MODEL: AiModel = DEFAULT_MODEL
/**
 * Room for an answer that lists every portal's id once (#1193): about 5 tokens an id, so 100 cut
 * a wide answer short. Still a fraction of a cent a call on Haiku.
 */
export const ROUTER_MAX_TOKENS = 300
export const ROUTE_FEATURE = 'route'
/** How long a plugin's terms hook may take before the last terms it gave are used. */
export const TERMS_TIMEOUT_MS = 1_000
/** The most terms kept per portal, and the longest one. */
const MAX_TERMS = 500
const MAX_TERM_CHARS = 80

/**
 * Why a message got the portals it did.
 * - `named`: its words name them (or the message it replies to does), with the chat's recent
 *   ones beside them (#1184), and never a hinted portal (#1388); `hint`: its words name none, but
 *   match a term of a portal that only knows about things (a product's name), which comes with
 *   the recent ones; `recent`: it names none, and the chat's last turn, under RECENT_MS ago,
 *   named or used them.
 * - `router` / `router-none`: the router picked some / none (core's own tools only).
 * - Every portal: `many` (more than MAX_PORTALS named), `follow-up` (it names none and follows a
 *   turn that left no portals, or too many), `few` (no more than MAX_PORTALS are on, so the
 *   router isn't worth a call), `think` (/think with nothing named), `low-budget` (#141: no
 *   router call), `router-failed` (an error, a cap, a refusal or an answer that isn't the
 *   schema's) and `router-wide` (it picked more than half, or its answer ran out of room, #1193).
 * - `plan`: a turn from the desktop prompt (ADR-0049): every portal with a tool that changes
 *   something, with no router call; the read tools only of those it names, if any (#995).
 */
export const SELECT_REASONS = [
  'named',
  'hint',
  'recent',
  'router',
  'router-none',
  'many',
  'follow-up',
  'few',
  'think',
  'low-budget',
  'router-failed',
  'router-wide',
  'plan',
] as const
export type SelectReason = (typeof SELECT_REASONS)[number]

/** A portal Silas has tools for, as selection sees it. */
export interface PortalInfo {
  id: string
  name: string
  /** Its one-line description, for the router. */
  about: string
  keywords: readonly string[]
}

export interface Selection {
  /** The portals picked, in the plugins' order: every candidate when `all`. */
  ids: string[]
  all: boolean
  reason: SelectReason
  /**
   * The portals the message names (or, naming none, the message it replies to). Naming none, the
   * portals its words hint at (`hint`); beside a named portal a hint is left out (#1388).
   */
  named: string[]
  /**
   * How many portals what the owner typed names: the only count that may escalate (#139). A hint
   * counts only where nothing is named, as only then does it load its portal (#1388).
   */
  typed: number
  /** What the router call cost, in US dollars; 0 when there was none. */
  usd: number
  /**
   * The portals the turn points at (ADR-0058), at most MAX_PORTALS, best first: those the message
   * names, then the chat's recent ones, then the router's picks. Where a turn would send every
   * portal (`all`, or a plan turn), their tools stay loaded and every other portal's are
   * deferred. Empty for a turn that points at none.
   */
  kept: string[]
}

/** The first MAX_PORTALS of these portals, each once, in the order given (ADR-0058). */
export const keptOf = (...lists: readonly (readonly string[])[]): string[] =>
  [...new Set(lists.flat())].slice(0, MAX_PORTALS)

/** The router's pick: some ids, none, or null when it failed; and what the call cost. */
export interface Routed {
  ids: string[] | null
  usd: number
  /** Its answer ran out of room (`ai_incomplete`): it was listing many, so a wide one (#1193). */
  cut?: true
}

/** Picks portals for a message the words didn't place. */
export type Router = (portals: readonly PortalInfo[]) => Promise<Routed>

export interface SelectInput {
  /** What the owner typed. */
  text: string
  /** The message the owner replied to, if any: its names count only when `text` names none. */
  quoted?: string
  /**
   * The portals that sent the message the owner replied to (an alert, a portal's reply) or that
   * its answer used, when chat memory still has it: they join whatever `text` names, since the
   * reply is about that message. Empty or absent when there is no such message.
   */
  quotedFrom?: readonly string[]
  /** The portals that are on and have tools, in the plugins' order. */
  portals: readonly PortalInfo[]
  /** Terms from the owner's data, by portal id. */
  terms: ReadonlyMap<string, readonly string[]>
  /**
   * The portals whose terms are things they only know about, read from a service outside (a
   * product's or a person's name, #1184): a match on one alone is a hint, not a name.
   */
  weak?: ReadonlySet<string>
  /**
   * What the chat's last turn left for a follow-up, when it was under RECENT_MS ago: the portals
   * it named or used, or none (`[]`). Null when there was no such turn.
   */
  recent: readonly string[] | null
  /** /think: the owner asked for depth, so a message nothing names gets every portal. */
  think?: boolean
  /** Low-budget mode (#141): no router call. */
  lowBudget?: boolean
  router: Router
}

/** A message's or a term's words: lowercase letters and digits, split on everything else. */
export const words = (s: string): string[] =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w !== '')

const singular = (w: string): string => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w)

/** At most one insertion, deletion, substitution or swap of neighbours between a and b. */
export function oneEdit(a: string, b: string): boolean {
  if (a === b) return true
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  if (a.length === b.length) {
    if (a.slice(i + 1) === b.slice(i + 1)) return true
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2)
  }
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1)
}

/**
 * A message word matches a term's word exactly, as a plural, or through one typo when the term's
 * word is long enough. A typo keeps the first letter, so "right" and "night" aren't "light".
 */
export const wordMatches = (word: string, term: string): boolean =>
  word === term ||
  singular(word) === singular(term) ||
  inflected(word, term) ||
  (term.length >= FUZZY_MIN && word.startsWith(term.charAt(0)) && oneEdit(word, term))

/** The shortest term word whose endings match (#1066): "lb" and "ate" stay exact. */
export const INFLECT_MIN = 4
/**
 * The common English endings a term word may carry (#1066). Not "er" or "ers": they make other
 * words of a portal's keywords ("lighter", "dealer", "strainer").
 */
const ENDINGS = ['ed', 'ing', 's', 'es'] as const
/** The endings that can double a last consonant ("logged") or drop a last "e" ("craved"). */
const VOWEL_ENDINGS = ['ed', 'ing'] as const
/**
 * The shortest term whose last "e" may drop: a 4-letter one ("live", "save", "rate") would name
 * its portal on everyday words ("living", "saving", "rated"), and a message naming only that
 * portal never reaches the router.
 */
export const DROP_E_MIN = 5

/**
 * The word is the term with a common ending (#1066): "weighed", "weighing", "craved",
 * "journaling". Deterministic, no AI.
 */
export function inflected(word: string, term: string): boolean {
  if (term.length < INFLECT_MIN) return false
  const rest = (stem: string, endings: readonly string[]) =>
    word.startsWith(stem) && endings.includes(word.slice(stem.length))
  const last = term.charAt(term.length - 1)
  return (
    rest(term, ENDINGS) ||
    (!/[aeiouwy]/.test(last) && rest(term + last, VOWEL_ENDINGS)) ||
    (last === 'e' && term.length >= DROP_E_MIN && rest(term.slice(0, -1), VOWEL_ENDINGS))
  )
}

/** The message's words contain the term's words, in order and next to each other. */
export function hasTerm(message: readonly string[], term: readonly string[]): boolean {
  if (term.length === 0) return false
  for (let i = 0; i + term.length <= message.length; i++) {
    if (term.every((t, k) => wordMatches(message[i + k] ?? '', t))) return true
  }
  return false
}

/** The words are the same, or one is the other's plural: never a typo or another ending. */
const sameWord = (a: string, b: string): boolean => a === b || singular(a) === singular(b)

/**
 * The message's words contain these words exactly (#1116), in order and next to each other; a
 * plural counts. For the owner's own terms, where one typo or ending away is another word.
 */
export function hasExactTerm(message: readonly string[], term: readonly string[]): boolean {
  if (term.length === 0) return false
  for (let i = 0; i + term.length <= message.length; i++) {
    if (term.every((t, k) => sameWord(message[i + k] ?? '', t))) return true
  }
  return false
}

/** What a portal's own words are: its name, its id and its keywords, read through one typo. */
const ownTermsOf = (p: PortalInfo): string[][] =>
  [p.name, p.id, ...p.keywords].map(words).filter((t) => t.length > 0)

/**
 * The owner's terms of a portal, as they may name it (#1116): matched exactly, and a one-word
 * term that is an everyday word of a message ("paste", "give") left out.
 */
const ownerTermsOf = (owned: readonly string[]): string[][] =>
  owned.map(words).filter((t) => t.length > 1 || (t.length === 1 && !COMMON_WORDS.has(t[0] ?? '')))

/** How many of a quote's first words must run on in a kept message for it to be that message. */
export const QUOTE_WORDS = 8
/** A quote shorter than this ("ok", "done") could be any message: it matches none. */
export const QUOTE_MIN_WORDS = 3

/**
 * Whether a reply's quote is this kept message (an answer, or a note of what was sent): the
 * quote's first words run on, in order, in the kept text's words. Telegram quotes what the owner
 * read, so a Markdown link is matched by its words, not its address. No AI.
 */
export function isQuoteOf(kept: string, quoted: string): boolean {
  const quote = words(quoted).slice(0, QUOTE_WORDS)
  if (quote.length < QUOTE_MIN_WORDS) return false
  const text = words(kept.replace(/\[([^\]\n]*)\]\([^)\s]*\)/g, '$1'))
  for (let i = 0; i + quote.length <= text.length; i++) {
    if (quote.every((w, k) => text[i + k] === w)) return true
  }
  return false
}

/**
 * The portals a message names, in the plugins' order. A portal in `weak` (#1184) is named only by
 * its own words: the owner's terms of it are things it knows about, not the portal itself.
 */
export function namedPortals(
  text: string,
  portals: readonly PortalInfo[],
  terms: ReadonlyMap<string, readonly string[]>,
  weak: ReadonlySet<string> = new Set(),
): string[] {
  const message = words(text)
  return portals
    .filter(
      (p) =>
        ownTermsOf(p).some((t) => hasTerm(message, t)) ||
        (!weak.has(p.id) &&
          ownerTermsOf(terms.get(p.id) ?? []).some((t) => hasExactTerm(message, t))),
    )
    .map((p) => p.id)
}

/**
 * The `weak` portals a message points at by one of their terms alone (#1184), such as a product's
 * name that is also a food: a hint that loads the portal when the message names none (#1388),
 * never the only reason to leave the others out. In the plugins' order.
 */
export function hintedPortals(
  text: string,
  portals: readonly PortalInfo[],
  terms: ReadonlyMap<string, readonly string[]>,
  weak: ReadonlySet<string>,
): string[] {
  const message = words(text)
  return portals
    .filter(
      (p) =>
        weak.has(p.id) &&
        !ownTermsOf(p).some((t) => hasTerm(message, t)) &&
        ownerTermsOf(terms.get(p.id) ?? []).some((t) => hasExactTerm(message, t)),
    )
    .map((p) => p.id)
}

/**
 * The portals a message touches, and why (see SelectReason). A message that names portals gets
 * those alone, so a chat that moves from one portal to the next carries one at a time.
 */
export async function touchedPortals(input: SelectInput): Promise<Selection> {
  const { portals } = input
  const weak = input.weak ?? new Set<string>()
  const typed = namedPortals(input.text, portals, input.terms, weak)
  const typedHints = hintedPortals(input.text, portals, input.terms, weak)
  // A reply that names nothing ("turn it off") takes the names of the message it quotes, unless
  // that names more than a few: then it's no guide, and the router gets both texts. A weak
  // portal's term in the quote is a hint there too, as in what the owner typed.
  const quoted =
    typed.length === 0 && input.quoted !== undefined
      ? namedPortals(input.quoted, portals, input.terms, weak)
      : []
  // A quote that names none hints as typed words do: "add two more" under "You have oat milk at
  // home" points at the store, with the chat's recent portals, never at the store alone.
  const quoteHints =
    typed.length === 0 && quoted.length === 0 && input.quoted !== undefined
      ? hintedPortals(input.quoted, portals, input.terms, weak)
      : []
  const hinted = portals
    .map((p) => p.id)
    .filter((id) => typedHints.includes(id) || quoteHints.includes(id))
  const fromWords = typed.length > 0 ? typed : quoted.length <= MAX_PORTALS ? quoted : []
  // A reply to a portal's own message keeps that portal, first, beside what the words name: "why
  // are my clothes fitting bad, I just buy XL" under the appearance check is Physique's, not
  // only the shop its "buy" may name.
  const from = portals.map((p) => p.id).filter((id) => input.quotedFrom?.includes(id) === true)
  const named = [...new Set([...from, ...fromWords])]
  // The chat's portals of the last ten minutes: its last turn's, and a portal's reply or alert.
  const recent = portals.map((p) => p.id).filter((id) => input.recent?.includes(id) === true)
  const inOrder = (ids: readonly string[]) =>
    portals.map((p) => p.id).filter((id) => ids.includes(id))
  // A hint counts only where nothing is named: beside a named portal it loads nothing (#1388).
  const hints = named.length > 0 ? [] : hinted
  const pick = (ids: string[], reason: SelectReason, usd = 0, best = ids): Selection => ({
    ids,
    all: false,
    reason,
    named: [...new Set([...named, ...hints])],
    // Only what the owner typed may escalate: a quote's hints count no more than its names.
    typed: typed.length + (named.length > 0 ? 0 : typedHints.length),
    usd,
    kept: keptOf(best),
  })
  /** Every portal, with the few the turn points at (`near`) kept loaded (ADR-0058). */
  const every = (reason: SelectReason, near: readonly string[] = [], usd = 0): Selection => ({
    ...pick(
      portals.map((p) => p.id),
      reason,
      usd,
    ),
    all: true,
    kept: keptOf(near),
  })
  if (named.length > MAX_PORTALS) return every('many', named)
  // The named portals, then the chat's recent ones, up to MAX_PORTALS (#1184): a tick sent right
  // after a portal's reply keeps that portal, whatever else its words name. A hinted portal is
  // not loaded beside them (#1388): "add oat milk to the shopping list" is To-do's, and the store
  // that once sold oat milk stays in reach through tool search (ADR-0063).
  if (named.length > 0) {
    const best = keptOf(named, recent)
    return pick(inOrder(best), 'named', 0, best)
  }
  // Only a hint ("oats" is also a product someone once ordered): that portal and the chat's
  // recent ones, never that portal alone as if the message had named it.
  if (hinted.length > 0) {
    const best = keptOf(hinted, recent)
    return pick(inOrder(best), 'hint', 0, best)
  }
  if (input.recent !== null) {
    // A follow-up to a turn that left nothing to go on ("yes" after every portal) gets them all.
    return recent.length === 0 || recent.length > MAX_PORTALS
      ? every('follow-up', recent)
      : pick(recent, 'recent')
  }
  if (input.think === true) return every('think')
  if (input.lowBudget === true) return every('low-budget')
  if (portals.length <= MAX_PORTALS) return every('few')
  const routed = await input.router(portals)
  // An answer cut short was listing many: every portal, as for a wide one, with those the message
  // (or the one it replies to) names kept loaded, as for too many named (#1193).
  if (routed.ids === null && routed.cut === true) {
    return every('router-wide', [...named, ...quoted], routed.usd)
  }
  if (routed.ids === null) return every('router-failed', [], routed.usd)
  const ids = portals.map((p) => p.id).filter((id) => routed.ids?.includes(id) === true)
  if (ids.length > portals.length / 2) return every('router-wide', ids, routed.usd)
  return pick(ids, ids.length === 0 ? 'router-none' : 'router', routed.usd)
}

/**
 * What a turn leaves for a follow-up (#140): the portals the message named and those whose tools
 * it called. A follow-up that named none and called none keeps the portals it followed. Never
 * the whole set it was given, so it doesn't grow from one message to the next.
 */
export function leftForFollowUp(picked: Selection, called: readonly string[]): string[] {
  const left = new Set([...picked.named, ...called])
  if (left.size === 0 && picked.reason === 'recent') return picked.ids
  return picked.ids.filter((id) => left.has(id))
}

/** What the router is told: the portals, one line each, and how to answer. */
export const routerSystem = (portals: readonly PortalInfo[]): string =>
  `You sort messages to an assistant by the areas of the owner's life ("portals") they need tools from. The portals:
${portals.map((p) => `- ${p.id}: ${p.name}, ${p.about}`).join('\n')}

Answer with the ids of the portals whose data or actions the message needs, usually one. Answer with none for a greeting, thanks, or a question no portal's data answers. Never pick a portal just in case.`

/**
 * The router: one Haiku call with structured output, charged to core:assistant as "route", under
 * the caps like any call. An id the answer repeats counts once. Any failure (an error, a cap, a
 * refusal, a stop, an answer that isn't the schema's) is null, which sends every portal; one
 * that ran out of room says so, since it was listing many (#1193).
 */
export function aiRouter(deps: {
  ai: AiService
  log: Logger
  text: string
  signal: AbortSignal
}): Router {
  return async (portals) => {
    const ids = portals.map((p) => p.id) as [string, ...string[]]
    const schema = z.object({ portals: z.array(z.enum(ids)) })
    try {
      const reply = await deps.ai.askJson(
        'assistant',
        schema,
        {
          model: ROUTER_MODEL,
          system: routerSystem(portals),
          messages: [{ role: 'user', content: `<message>\n${deps.text}\n</message>` }],
          maxTokens: ROUTER_MAX_TOKENS,
        },
        deps.signal,
        ROUTE_FEATURE,
      )
      return { ids: [...new Set(reply.output.portals)], usd: reply.usd }
    } catch (err) {
      // A code, never the message or Claude's reply.
      const code = err instanceof ActionError ? err.code : 'failed'
      deps.log.warn({ code }, 'portal router failed, sending every portal')
      return code === 'ai_incomplete' ? { ids: null, usd: 0, cut: true } : { ids: null, usd: 0 }
    }
  }
}

/**
 * Terms from the owner's data per portal (the plugins' `terms` hooks): asked for once, kept in
 * memory, and asked for again at the next message after the plugin emits "<id>.updated". A hook
 * that fails or takes too long keeps the terms it gave last. A message that comes while a load
 * runs waits for it too, so none in core's first second goes without the owner's terms. Never
 * logged.
 */
export class PortalTermsCache {
  readonly #host: PluginHost
  readonly #log: Logger
  readonly #terms = new Map<string, readonly string[]>()
  readonly #stale = new Set<string>()
  /** The loads running now, by portal id. */
  readonly #loading = new Map<string, Promise<void>>()

  constructor(deps: { host: PluginHost; log: Logger; bus?: EventBus }) {
    this.#host = deps.host
    this.#log = deps.log
    for (const p of deps.host.registry.plugins) {
      if (p.terms === null) continue
      const id = p.manifest.id
      this.#stale.add(id)
      deps.bus?.subscribe([`${id}.updated`], () => this.#stale.add(id))
    }
  }

  /**
   * Every portal's terms, the changed ones asked for first, after any load already running. A
   * portal that changes while its load runs stays stale, and is asked again once that one ends.
   */
  async get(): Promise<ReadonlyMap<string, readonly string[]>> {
    for (const id of [...this.#stale]) {
      if (this.#loading.has(id)) continue
      this.#stale.delete(id)
      this.#loading.set(
        id,
        this.#load(id).finally(() => this.#loading.delete(id)),
      )
    }
    await Promise.all(this.#loading.values())
    return this.#terms
  }

  async #load(id: string): Promise<void> {
    const hook = this.#host.registry.plugins.find((p) => p.manifest.id === id)?.terms ?? null
    if (hook === null) return
    const signal = AbortSignal.timeout(TERMS_TIMEOUT_MS)
    try {
      // As a call for the assistant: a hook that asks for AI is refused (#138).
      const ctx = this.#host.context(id, signal, { action: `${id}.terms`, via: 'assistant' })
      const got = await abortable(Promise.resolve(hook(ctx)), signal)
      this.#terms.set(
        id,
        got
          .filter((t): t is string => typeof t === 'string')
          .map((t) => t.trim().slice(0, MAX_TERM_CHARS))
          .filter((t) => t !== '')
          .slice(0, MAX_TERMS),
      )
    } catch (err) {
      // Asked again at the next message; until then, the terms it gave last.
      this.#stale.add(id)
      // The plugin's id and the error's name only: terms are the owner's data.
      this.#log.warn(
        { plugin: id, err: err instanceof Error ? err.name : 'unknown' },
        'portal terms failed',
      )
    }
  }
}

/**
 * The most tools a plan turn carries (#975): a bound on the request, past which whole portals
 * are left out, last first, and named in the answer.
 */
export const MAX_PLAN_TOOLS = 120

/**
 * The portals of a plan turn (ADR-0049, #975): every portal that has a tool which changes
 * something, with no router call. A message that names some of them (#995) carries their read
 * tools and only the write tools of the rest; one that names none carries every tool, as before.
 * `strictTools` is how many tools get the API's strict mode (prompt.ts `MAX_STRICT_TOOLS`, none
 * since #1387): when some do and the turn carries more tools than that, the portals the message
 * names come first, so their tools are the strict ones; otherwise the plugins' order stands and
 * the cached prefix with it. Past `maxTools` a portal is left out whole, unless the message names
 * it: the named ones are counted first, whatever the order. The portals it names, then the chat's
 * `recent` ones, are the ones whose tools stay loaded where the rest are deferred (`kept`,
 * ADR-0058).
 */
export function planPortals(input: {
  text: string
  /** What the chat's last turn left, when it was under RECENT_MS ago; null or none: nothing. */
  recent?: readonly string[] | null
  /**
   * The portals with at least one write tool, in the plugins' order, with their tool counts:
   * all of them (`tools`), and the write tools among them (`writes`, all when not given).
   */
  portals: readonly (PortalInfo & { tools: number; writes?: number })[]
  terms: ReadonlyMap<string, readonly string[]>
  /** The portals whose terms only hint at them (#1184): named by their own words alone. */
  weak?: ReadonlySet<string>
  /** Core's own tools, which every message carries. */
  ownTools: number
  strictTools: number
  maxTools?: number
}): { picked: Selection; left: string[] } {
  const { portals } = input
  const named = namedPortals(input.text, portals, input.terms, input.weak)
  const first = new Set(named)
  const carried = (p: (typeof portals)[number]): number =>
    named.length === 0 || first.has(p.id) ? p.tools : (p.writes ?? p.tools)
  const total = input.ownTools + portals.reduce((n, p) => n + carried(p), 0)
  const order =
    input.strictTools > 0 && total > input.strictTools
      ? [...portals.filter((p) => first.has(p.id)), ...portals.filter((p) => !first.has(p.id))]
      : [...portals]
  const max = input.maxTools ?? MAX_PLAN_TOOLS
  const ids: string[] = []
  const left: string[] = []
  // The named portals always go, so their tools are counted before any other's.
  let count = input.ownTools + portals.reduce((n, p) => n + (first.has(p.id) ? carried(p) : 0), 0)
  for (const p of order) {
    if (first.has(p.id)) ids.push(p.id)
    else if (count + carried(p) <= max) {
      ids.push(p.id)
      count += carried(p)
    } else left.push(p.id)
  }
  const recent = ids.filter((id) => input.recent?.includes(id) === true)
  const kept = keptOf(
    named.filter((id) => ids.includes(id)),
    recent,
  )
  return {
    picked: { ids, all: false, reason: 'plan', named, typed: named.length, usd: 0, kept },
    left,
  }
}

/**
 * The portals a plan turn gives their read tools, day lines and masters, in full (#995): those
 * its message names. Null for a plan turn that names none, which gives them to every portal it
 * carries, fitted to the turn's limits as before, and for any other turn.
 */
export const planFocus = (picked: Selection | null): ReadonlySet<string> | null =>
  picked?.reason === 'plan' && picked.named.length > 0 ? new Set(picked.named) : null
