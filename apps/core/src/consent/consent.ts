// Consent by sensitivity class (#112): the one place every reader asks whether some data may go
// somewhere. It joins the owner's grid (store.ts) with the data catalog (#106): a portal's classes
// are all its entries' classes, and a tool result's are those of the entries whose `readBy` names
// the action. What is sent on a portal's behalf without an action (a ctx.ai call, an alert, a
// nudge, a command's reply, an export, its daily line) is kept back when any of its classes is.
//
// What the model reads goes to the AI, and in a turn on a chat door to that door too: the answer
// carries it there. A turn runs inside `onTurn(door, …)`, so the readers that filter row by row
// (recall, the memory tool, the days tool) ask `model()` and need no door passed down to them.
//
// Logs carry the class, the destination and an action's or a portal's name, never the content.
import { AsyncLocalStorage } from 'node:async_hooks'
import { DATA_CLASSES } from '@silas/sdk'
import {
  classesOf,
  CORE_PORTAL,
  memoryClassDefault,
  type CatalogPlugin,
} from '../data-catalog/read.ts'
import { CORE_DATA } from '../db/schema/data-catalog.ts'
import type { Logger } from '../log.ts'
import type { MemoryPolicy } from '../memory/fact.ts'
import type { ConsentDestination, ConsentGrid, PolicyDestination } from './grid.ts'
import type { ConsentStore } from './store.ts'

/**
 * What a portal with a class the owner keeps off Telegram sends there instead of its alert or its
 * command's reply: one neutral line, with no photo and no button, naming nothing.
 */
export const NEUTRAL_LINE = 'Something needs you in the hub.'
/** The same for a nudge's message (#145): no values, no names. */
export const NEUTRAL_NUDGE = 'A check-in is due.'
/** The same for a proposal (#148): no title, no why, no change, no button. */
export const NEUTRAL_PROPOSAL = 'A suggestion waits in the hub.'

/** What consent reads of a proposal (#148): a ProposalRow is one. */
export interface ProposalClassed {
  kind: string
  portal: string | null
  /** The payload as stored: canonical JSON. */
  payload: string
}

/** Why something was kept back: the class the owner keeps from the destination. */
export interface Refusal {
  class: string
  to: ConsentDestination
}

/** What a refusal's log line names besides the class and destination: never the content. */
export type Refused = { action: string } | { portal: string }

/** Core's entries whose rows carry their own class (facts, daily lines): their readers filter. */
const ROWED = new Set(CORE_DATA.filter((e) => e.perRow === true).map((e) => e.name))

export class Consent {
  readonly store: ConsentStore
  readonly #plugins: () => readonly CatalogPlugin[]
  readonly #log: Logger
  /** The chat door of the turn in hand, if it has one (ADR-0022: the hub PC's screens don't). */
  readonly #turn = new AsyncLocalStorage<ConsentDestination | null>()

  constructor(deps: {
    store: ConsentStore
    /** The running portals: their masters' `knows.data` hold their classes. */
    plugins: () => readonly CatalogPlugin[]
    log: Logger
  }) {
    this.store = deps.store
    this.#plugins = deps.plugins
    this.#log = deps.log.child({ component: 'consent' })
  }

  grid(): ConsentGrid {
    return this.store.grid()
  }

  /** Whether data of this class may go there now: never `secret`, always the hub PC's screens. */
  allows(cls: unknown, to: PolicyDestination): boolean {
    return this.store.allows(cls, to)
  }

  /**
   * Runs one turn of Silas's on a chat door (`telegram`), or on the hub PC's screens (`null`):
   * everything the model reads inside it is checked against that door too.
   */
  onTurn<T>(door: ConsentDestination | null, fn: () => Promise<T>): Promise<T> {
    return this.#turn.run(door, fn)
  }

  /** Whether a turn on this door is the one running (so a turn is wrapped once). */
  inTurn(door: ConsentDestination | null): boolean {
    return this.#turn.getStore() === door
  }

  /** Where what the model reads goes now: the AI, and the door of the turn in hand. */
  model(): ConsentDestination[] {
    const door = this.#turn.getStore() ?? null
    return door === null || door === 'ai' ? ['ai'] : ['ai', door]
  }

  /** The first of `classes` kept from any of `to`; null when every one may go to each. */
  blocked(classes: readonly string[], to: readonly ConsentDestination[]): Refusal | null {
    for (const d of to) {
      for (const c of classes) if (!this.allows(c, d)) return { class: c, to: d }
    }
    return null
  }

  /**
   * What a portal sends on its own behalf, with no action to name its data: kept back when any of
   * its classes is. `classes` narrows it (a ctx.ai request that declares its own).
   */
  forPortal(
    portal: string,
    to: readonly ConsentDestination[],
    classes?: readonly string[],
  ): Refusal | null {
    return this.blocked(classes ?? classesOf(this.#plugins(), portal), to)
  }

  /**
   * A proposal's message (#148): a memory fact carries its own class, else the default of the
   * portal it is filed under (ADR-0076 decision 6); any other kind its portal's classes, and one
   * with no portal none.
   */
  forProposal(p: ProposalClassed, to: readonly ConsentDestination[]): Refusal | null {
    const plugins = this.#plugins()
    if (p.kind === 'memory') {
      let fact: { portal?: unknown; sensitivity?: unknown } = {}
      try {
        fact = JSON.parse(p.payload) as typeof fact
      } catch {
        // A payload that isn't JSON says nothing of its class: the portal's default stands.
      }
      if (typeof fact.sensitivity === 'string') return this.blocked([fact.sensitivity], to)
      const portal = typeof fact.portal === 'string' ? fact.portal : (p.portal ?? 'general')
      return this.blocked([memoryClassDefault(plugins, portal)], to)
    }
    if (p.portal === null || p.portal === CORE_PORTAL) return null
    return this.blocked(classesOf(plugins, p.portal), to)
  }

  /**
   * A tool's result: the classes of every entry whose `readBy` names the action (its current
   * name). An entry whose rows carry their own class is left to its reader, which keeps each row
   * by `model()`: so the memory tool and the days tool stay offered, and hide what they must.
   */
  forTool(action: string, to: readonly ConsentDestination[]): Refusal | null {
    const entries = [
      ...CORE_DATA.filter((e) => !ROWED.has(e.name)),
      ...this.#plugins().flatMap((p) => p.manifest.master?.knows?.data ?? []),
    ].filter((e) => e.readBy.includes(action))
    return this.blocked(
      DATA_CLASSES.filter((c) => entries.some((e) => e.class === c)),
      to,
    )
  }

  /**
   * A portal's list of choices for Silas (#1352, ADR-0036): the classes of the entries whose
   * `readBy` names its action, or, when none does, every class of its portal, as for what a
   * portal sends on its own behalf. So a list no entry declares never slips past its portal's.
   */
  forList(action: string, portal: string, to: readonly ConsentDestination[]): Refusal | null {
    const named = this.#plugins()
      .flatMap((p) => p.manifest.master?.knows?.data ?? [])
      .some((e) => e.readBy.includes(action))
    return named ? this.forTool(action, to) : this.forPortal(portal, to)
  }

  /** The memory store's policy (ADR-0076 decision 6): `ai` is the model and the turn's door. */
  readonly memoryPolicy: MemoryPolicy = (cls, to) =>
    to === 'ai' ? this.blocked([cls], this.model()) === null : this.allows(cls, to)

  /** Logs what was kept back: its class, where it was going and its name, never the content. */
  refused(
    refusal: Refusal,
    what: Refused,
    msg = 'kept back: the owner keeps its class from there',
  ): void {
    this.#log.info({ class: refusal.class, destination: refusal.to, ...what }, msg)
  }
}
