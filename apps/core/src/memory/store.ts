// Silas's memory (#151): the one way in and out of `memory_facts`. It enforces #150's rules on
// every write (one line of 1 to 300 characters, 1,000 facts and 30 pinned at most, no `secret`
// class, nothing a stored secret or a secret shape is in, a portal that runs or `general`) and
// works out each fact's age on read. Writes take turns, so a count and the write it guards can't
// interleave with another write. Logs carry ids, portals, sources and counts, never a fact's text.
import { randomUUIDv7 } from 'node:crypto'
import { secretShapeIn, squash } from '@silas/sdk'
import { and, count, desc, eq, inArray, type SQL } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import { memoryFacts } from '../db/schema/core.ts'
import type { Logger } from '../log.ts'
import {
  aged,
  everyClassEverywhere,
  GENERAL,
  generalForEveryPortal,
  MEMORY_CLASSES,
  MEMORY_RULES,
  MemoryError,
  type ClassOfPortal,
  type FactRow,
  type MemoryClass,
  type MemoryDestination,
  type MemoryExport,
  type MemoryFact,
  type MemoryPolicy,
  type MemorySource,
} from './fact.ts'

/** A new fact. The class defaults from its portal; the confidence from its source. */
export interface NewFact {
  text: string
  /** A running portal's id, or `general`. */
  portal: string
  source: MemorySource
  /** Refused as `secret`; the portal's default class when not given. */
  sensitivity?: string
  /**
   * Only for `nudge-stats` and `weekly-review`, which need it: their stats' strength, 0.5 to
   * 0.9. The owner's and a chat's facts start at 1.
   */
  confidence?: number
  pinned?: boolean
  /** The #148 proposal whose Approve saves it. */
  proposal?: number | null
  /** The stats finding's key (#154, #110). */
  finding?: string | null
}

/** An edit: each field given is changed; the fact counts as confirmed now. */
export interface FactPatch {
  text?: string
  portal?: string
  /** Refused as `secret`. A fact moved to another portal keeps its class unless this says. */
  sensitivity?: string
}

/** What `list` and `search` keep. Every field is optional; together they all must hold. */
export interface FactFilter {
  /** One portal (or `general`), or any of several. */
  portal?: string | readonly string[]
  source?: MemorySource
  pinned?: boolean
  stale?: boolean
  /** The stats finding's key: a stats run finds the fact it made before. */
  finding?: string
  /** Only the facts whose class may go here, by the store's policy (#112) or `policy`. */
  to?: MemoryDestination
  policy?: MemoryPolicy
}

/** A case-insensitive word of a search: letters and digits, any script. */
const WORD = /[\p{L}\p{N}]+/gu
const wordsOf = (text: string): string[] => [
  ...new Set((text.toLowerCase().match(WORD) ?? []).filter((w) => w !== '')),
]

/**
 * A card or account number: 13 to 19 digits, spaces or dashes between them allowed, that pass
 * the Luhn check (#150 never stores account or card numbers).
 */
function cardNumberIn(text: string): boolean {
  for (const run of text.match(/\d[\d -]{11,}\d/g) ?? []) {
    const digits = run.replace(/[ -]/g, '')
    if (digits.length < 13 || digits.length > 19) continue
    let sum = 0
    for (let i = 0; i < digits.length; i++) {
      let d = Number(digits[digits.length - 1 - i])
      if (i % 2 === 1) {
        d *= 2
        if (d > 9) d -= 9
      }
      sum += d
    }
    if (sum % 10 === 0) return true
  }
  return false
}

const isClass = (v: string): v is MemoryClass => (MEMORY_CLASSES as readonly string[]).includes(v)

/** The owner's own words: from the hub or a chat, not a stats run. */
const isOwners = (source: MemorySource): boolean => source === 'owner' || source === 'chat'

/** The more sensitive of two classes: MEMORY_CLASSES runs least to most, as DATA_CLASSES does. */
const stricter = (a: MemoryClass, b: MemoryClass): MemoryClass =>
  MEMORY_CLASSES.indexOf(b) > MEMORY_CLASSES.indexOf(a) ? b : a

export class MemoryStore {
  readonly #db: Db
  readonly #log: Logger
  readonly #secrets: { scrubText(text: string): string }
  readonly #portals: () => readonly string[]
  readonly #classOf: ClassOfPortal
  readonly #policy: MemoryPolicy
  readonly #now: () => Date
  #turn: Promise<unknown> = Promise.resolve()

  constructor(deps: {
    db: Db
    log: Logger
    /** Core's scrubber: a fact that holds a value it masks is refused. */
    secrets: { scrubText(text: string): string }
    /** The running portals' ids: a fact is filed under one of them or `general`. */
    portals: () => readonly string[]
    /** A portal's default class (#106); `general` for every portal when not given. */
    classOf?: ClassOfPortal
    /** Which class may go where (#112); every class everywhere when not given. */
    policy?: MemoryPolicy
    now?: () => Date
  }) {
    this.#db = deps.db
    this.#log = deps.log.child({ component: 'memory' })
    this.#secrets = deps.secrets
    this.#portals = deps.portals
    this.#classOf = deps.classOf ?? generalForEveryPortal
    this.#policy = deps.policy ?? everyClassEverywhere
    this.#now = deps.now ?? (() => new Date())
  }

  /** Runs `fn` after every write before it, so writes never interleave. */
  #inTurn<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.#turn.then(fn, fn)
    this.#turn = run.catch(() => undefined)
    return run
  }

  /**
   * Saves a new fact after every rule; a MemoryError says which one refused it. A fact its portal
   * already holds (the same words, whatever their case or spacing) is never stored twice, as a
   * double submit or a second "remember …" would: the one kept counts as confirmed now, is pinned
   * when this asks for a pin, and is the answer. It takes the higher of the two confidences, the
   * owner's or a chat's source over a stats one, and the stricter of the two classes, so saying a
   * fact again never lowers its trust or loosens where it may go.
   */
  add(input: NewFact): Promise<MemoryFact> {
    return this.#inTurn(async () => {
      const text = this.#text(input.text)
      const portal = this.#portal(input.portal)
      const sensitivity =
        input.sensitivity === undefined ? this.#classOf(portal) : this.#class(input.sensitivity)
      const confidence = confidenceFor(input.source, input.confidence)
      const pinned = input.pinned ?? false
      const kept = await this.#same(portal, text)
      if (kept !== undefined) {
        const pin = pinned && !kept.pinned
        if (pin) await this.#roomToPin()
        const at = this.#now().toISOString()
        const row = await this.#update(kept.id, {
          lastConfirmedAt: at,
          updatedAt: at,
          confidence: Math.max(kept.confidence, confidence),
          ...(isOwners(input.source) && !isOwners(kept.source) ? { source: input.source } : {}),
          sensitivity: stricter(kept.sensitivity, sensitivity),
          ...(pin ? { pinned: true } : {}),
        })
        this.#log.info(
          { fact: row.id, portal, source: input.source, pinned: row.pinned },
          'memory fact said again, confirmed',
        )
        return aged(row, this.#now())
      }
      if ((await this.#count()) >= MEMORY_RULES.maxFacts) {
        throw new MemoryError(
          'too_many_facts',
          `Memory holds ${String(MEMORY_RULES.maxFacts)} facts already: forget one first.`,
        )
      }
      if (pinned) await this.#roomToPin()
      const at = this.#now().toISOString()
      const [row] = await this.#db.orm
        .insert(memoryFacts)
        .values({
          id: randomUUIDv7(),
          text,
          portal,
          source: input.source,
          confidence,
          sensitivity,
          createdAt: at,
          lastConfirmedAt: at,
          updatedAt: at,
          pinned,
          proposal: input.proposal ?? null,
          finding: input.finding ?? null,
        })
        .returning()
      if (row === undefined) throw new Error('the memory insert returned no row')
      this.#log.info(
        { fact: row.id, portal, source: row.source, proposal: row.proposal, pinned },
        'memory fact added',
      )
      return aged(row, this.#now())
    })
  }

  /** Changes a fact's text, portal or class; it counts as confirmed now. */
  edit(id: string, patch: FactPatch): Promise<MemoryFact> {
    return this.#inTurn(async () => {
      const old = await this.#mustGet(id)
      const set: Partial<FactRow> = {}
      if (patch.text !== undefined) set.text = this.#text(patch.text)
      // A fact already under a portal that's now off keeps it; a move needs one that runs.
      if (patch.portal !== undefined && patch.portal !== old.portal) {
        set.portal = this.#portal(patch.portal)
      }
      if (patch.sensitivity !== undefined) set.sensitivity = this.#class(patch.sensitivity)
      const at = this.#now().toISOString()
      const row = await this.#update(id, { ...set, lastConfirmedAt: at, updatedAt: at })
      this.#log.info(
        { fact: id, portal: row.portal, fields: Object.keys(set) },
        'memory fact edited',
      )
      return aged(row, this.#now())
    })
  }

  /** Pins or unpins a fact: at most 30 pinned. A pinned fact never goes stale. */
  pin(id: string, pinned: boolean): Promise<MemoryFact> {
    return this.#inTurn(async () => {
      const old = await this.#mustGet(id)
      if (old.pinned === pinned) return aged(old, this.#now())
      if (pinned) await this.#roomToPin()
      const row = await this.#update(id, { pinned, updatedAt: this.#now().toISOString() })
      this.#log.info({ fact: id, portal: row.portal, pinned }, 'memory fact pinned')
      return aged(row, this.#now())
    })
  }

  /** "Still true" (or the same stats finding again): last confirmed is now. Never the text. */
  confirm(id: string): Promise<MemoryFact> {
    return this.#inTurn(async () => {
      await this.#mustGet(id)
      const at = this.#now().toISOString()
      const row = await this.#update(id, { lastConfirmedAt: at, updatedAt: at })
      this.#log.info({ fact: id, portal: row.portal }, 'memory fact confirmed')
      return aged(row, this.#now())
    })
  }

  /** Deletes one fact; false when there was none. */
  forget(id: string): Promise<boolean> {
    return this.#inTurn(async () => {
      const gone = await this.#db.orm
        .delete(memoryFacts)
        .where(eq(memoryFacts.id, id))
        .returning({ portal: memoryFacts.portal })
      const portal = gone[0]?.portal
      if (portal !== undefined) this.#log.info({ fact: id, portal }, 'memory fact forgotten')
      return portal !== undefined
    })
  }

  /**
   * Deletes every fact, or every fact of one portal: the owner's delete-all, and what a portal's
   * delete-all (#116) calls. Answers how many went.
   */
  forgetAll(opts: { portal?: string } = {}): Promise<number> {
    return this.#inTurn(async () => {
      const gone = await this.#db.orm
        .delete(memoryFacts)
        .where(opts.portal === undefined ? undefined : eq(memoryFacts.portal, opts.portal))
        .returning({ id: memoryFacts.id })
      this.#log.info({ portal: opts.portal ?? 'all', count: gone.length }, 'memory facts forgotten')
      return gone.length
    })
  }

  async get(id: string): Promise<MemoryFact | undefined> {
    const [row] = await this.#db.orm.select().from(memoryFacts).where(eq(memoryFacts.id, id))
    return row === undefined ? undefined : aged(row, this.#now())
  }

  /** The facts the filter keeps: pinned first, then the most trusted now, then the newest. */
  async list(filter: FactFilter = {}): Promise<MemoryFact[]> {
    const now = this.#now()
    const rows = await this.#db.orm
      .select()
      .from(memoryFacts)
      .where(and(...this.#where(filter)))
      .orderBy(desc(memoryFacts.id))
    return rows
      .map((r) => aged(r, now))
      .filter((f) => this.#keeps(f, filter))
      .sort(byRank)
  }

  /**
   * The facts whose text holds any of the words (case-insensitive), the most words matched
   * first, then as `list` orders them. No words, no facts. `filter` narrows it as for `list`
   * (its `portal` is the set of portals searched).
   */
  async search(words: string, filter: FactFilter = {}): Promise<MemoryFact[]> {
    const wanted = wordsOf(words)
    if (wanted.length === 0) return []
    const scored = (await this.list(filter))
      .map((f) => {
        const text = f.text.toLowerCase()
        return { f, hits: wanted.filter((w) => text.includes(w)).length }
      })
      .filter((s) => s.hits > 0)
    return scored.sort((a, b) => b.hits - a.hits || byRank(a.f, b.f)).map((s) => s.f)
  }

  /** Every fact with all its stored fields, oldest first. */
  async export(): Promise<MemoryExport> {
    const facts = await this.#db.orm.select().from(memoryFacts).orderBy(memoryFacts.id)
    this.#log.info({ count: facts.length }, 'memory exported')
    return { exportedAt: this.#now().toISOString(), count: facts.length, facts }
  }

  /** How many facts there are, of one portal when given. */
  async count(portal?: string): Promise<number> {
    return await this.#count(portal)
  }

  async #count(portal?: string): Promise<number> {
    const [row] = await this.#db.orm
      .select({ n: count() })
      .from(memoryFacts)
      .where(portal === undefined ? undefined : eq(memoryFacts.portal, portal))
    return row?.n ?? 0
  }

  /** The portal's fact with these words (as kept: one line), whatever their case; the oldest. */
  async #same(portal: string, text: string): Promise<FactRow | undefined> {
    const words = text.toLowerCase()
    const rows = await this.#db.orm
      .select()
      .from(memoryFacts)
      .where(eq(memoryFacts.portal, portal))
      .orderBy(memoryFacts.id)
    return rows.find((r) => r.text.toLowerCase() === words)
  }

  async #roomToPin(): Promise<void> {
    const [row] = await this.#db.orm
      .select({ n: count() })
      .from(memoryFacts)
      .where(eq(memoryFacts.pinned, true))
    if ((row?.n ?? 0) >= MEMORY_RULES.maxPinned) {
      throw new MemoryError(
        'too_many_pinned',
        `${String(MEMORY_RULES.maxPinned)} facts are pinned already: unpin one first.`,
      )
    }
  }

  async #mustGet(id: string): Promise<FactRow> {
    const [row] = await this.#db.orm.select().from(memoryFacts).where(eq(memoryFacts.id, id))
    if (row === undefined) throw new MemoryError('unknown_fact', 'No such memory fact.')
    return row
  }

  async #update(id: string, set: Partial<FactRow>): Promise<FactRow> {
    const [row] = await this.#db.orm
      .update(memoryFacts)
      .set(set)
      .where(eq(memoryFacts.id, id))
      .returning()
    if (row === undefined) throw new MemoryError('unknown_fact', 'No such memory fact.')
    return row
  }

  /**
   * Why a fact can't hold this text, or null: it looks like a secret or a card number, or holds a
   * value core keeps as a stored secret. Both the text as given and as squashed are checked, so a
   * stored secret with a tab or a run of spaces in it is caught too. The `memory` proposal kind
   * runs it at propose and edit; `add` and `edit` run it again. The reason never holds the value.
   */
  secretIn(raw: string): string | null {
    for (const text of new Set([raw, squash(raw)])) {
      const shape = secretShapeIn(text) ?? (cardNumberIn(text) ? 'card or account number' : null)
      if (shape !== null) return `A fact never holds a secret: this looks like a ${shape}.`
      if (this.#secrets.scrubText(text) !== text) {
        return 'A fact never holds a secret: this holds a stored one.'
      }
    }
    return null
  }

  /** The text as kept: one line, 1 to 300 characters, holding no secret. */
  #text(raw: string): string {
    const text = squash(raw)
    if (text.length === 0 || text.length > MEMORY_RULES.maxText) {
      throw new MemoryError(
        'invalid_fact',
        `A fact is one line of 1 to ${String(MEMORY_RULES.maxText)} characters.`,
      )
    }
    const secret = this.secretIn(raw)
    if (secret !== null) throw new MemoryError('secret', secret)
    return text
  }

  #portal(portal: string): string {
    if (portal === GENERAL || this.#portals().includes(portal)) return portal
    throw new MemoryError(
      'unknown_portal',
      `A fact is filed under a portal that is on, or under "${GENERAL}".`,
    )
  }

  #class(value: string): MemoryClass {
    if (value === 'secret') {
      throw new MemoryError('secret', 'A fact is never of the secret class: secrets stay out.')
    }
    if (!isClass(value)) {
      throw new MemoryError(
        'invalid_fact',
        `A fact's class is one of ${MEMORY_CLASSES.join(', ')}.`,
      )
    }
    return value
  }

  /** The filter's parts the database can answer. */
  #where(filter: FactFilter): (SQL | undefined)[] {
    const portals = filter.portal === undefined ? undefined : [filter.portal].flat()
    return [
      portals === undefined ? undefined : inArray(memoryFacts.portal, portals),
      filter.source === undefined ? undefined : eq(memoryFacts.source, filter.source),
      filter.pinned === undefined ? undefined : eq(memoryFacts.pinned, filter.pinned),
      filter.finding === undefined ? undefined : eq(memoryFacts.finding, filter.finding),
    ]
  }

  /** The parts only a read can answer: whether it is stale now, and where its class may go. */
  #keeps(f: MemoryFact, filter: FactFilter): boolean {
    if (filter.stale !== undefined && f.stale !== filter.stale) return false
    if (filter.to !== undefined && !(filter.policy ?? this.#policy)(f.sensitivity, filter.to)) {
      return false
    }
    return true
  }
}

/** The owner's and a chat's start at 1; a stats fact needs its strength, 0.5 to 0.9. */
function confidenceFor(source: MemorySource, given: number | undefined): number {
  if (source === 'owner' || source === 'chat') {
    if (given !== undefined && given !== MEMORY_RULES.ownerConfidence) {
      throw new MemoryError('invalid_fact', "The owner's and a chat's facts start at 1.")
    }
    return MEMORY_RULES.ownerConfidence
  }
  const { min, max } = MEMORY_RULES.statsConfidence
  if (given === undefined || !(given >= min && given <= max)) {
    throw new MemoryError(
      'invalid_fact',
      `A stats fact starts at its stats' strength, ${String(min)} to ${String(max)}.`,
    )
  }
  return given
}

/** Pinned first, then the most trusted now, then the newest (ids are time-sortable). */
function byRank(a: MemoryFact, b: MemoryFact): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
  if (a.effectiveConfidence !== b.effectiveConfidence) {
    return b.effectiveConfidence - a.effectiveConfidence
  }
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0
}
