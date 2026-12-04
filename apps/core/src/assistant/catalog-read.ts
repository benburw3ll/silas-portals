// The catalog as Silas reads it (#293, #1352): what an automation may name, cut to what fits a
// tool result. The whole catalog (#291) carries every action's JSON Schema and is far too large.
// With no portal: the trigger, condition and action kinds with their fields, and which running
// portals have events or actions to name. With a portal, in one read: the kinds again, its event
// topics and their payload's fields, the alerts an `answer` trigger may name, the actions an
// automation may call, each with the owner's `may` and its input, its checks (ADR-0088: what a
// `check` condition may ask, each with its input and its answer's fields), and its lists: the
// choices a choice param may name, each with its id (read as the hub's Automations page reads
// them). A portal that is off is left out; no AI.
//
// The lists are the one part that is portal data, and only labels the portal's own reads already
// give Silas (a room's name, a light's). ADR-0036 binds them: a list goes only from a running
// portal, only when the owner's consent lets its class reach the AI and the turn's door (a sense's
// `activity` never does until the owner allows it), and one left out says so by its name.
import { ActionError } from '@silas/sdk'
import type { Catalog, CatalogAction, CatalogEvent, PortalEntry } from '../catalog/service.ts'
import type { Logger } from '../log.ts'
import type { JsonSchema } from '../plugins/tools.ts'

/**
 * The most a catalog read with no portal answers; a longer one is cut in steps, and says so. The
 * kinds are never cut, and take most of it: it grew with the `check` kind (ADR-0088).
 */
export const CATALOG_RESULT_CHARS = 8000

/**
 * The most a catalog read with a portal answers (#1352): the kinds, which are never cut, and the
 * portal's part, cut in steps to fit beside them.
 */
export const CATALOG_PORTAL_CHARS = 14_000

/** The most choices one list answers (#1352); a longer one says how many it left out. */
export const MAX_LIST_CHOICES = 50

/** `core` names core's own events, which no portal declares. */
const CORE = 'core'

const size = (value: unknown): number => JSON.stringify(value).length

/** The names of a schema's fields, a required one plain and an optional one with a "?". */
function fields(schema: JsonSchema): string[] {
  const s = schema as { properties?: Record<string, unknown>; required?: unknown }
  const required = new Set(Array.isArray(s.required) ? (s.required as unknown[]) : [])
  return Object.keys(s.properties ?? {}).map((name) => (required.has(name) ? name : `${name}?`))
}

const eventOf = (e: CatalogEvent) => ({
  topic: e.topic,
  ...(e.label === undefined ? {} : { label: e.label }),
  description: e.description,
  fields: fields(e.payload),
})

/** How much of an action a read carries: its input's schema, its fields, or its name alone. */
type Detail = 'schema' | 'fields' | 'names'

const actionOf = (a: CatalogAction, detail: Detail) => ({
  name: a.name,
  ...(a.label === null ? {} : { label: a.label }),
  may: a.may,
  ...(detail === 'names' ? {} : { description: a.description }),
  ...(detail === 'schema' ? { input: a.input } : {}),
  ...(detail === 'fields' ? { fields: fields(a.input) } : {}),
})

/**
 * A check as Silas reads it (ADR-0088): what a `check` condition names, asks with and compares.
 * Never less than its input's fields and its answer's: a check by its name alone can't be
 * written. One the owner's consent keeps back is its name and why, and nothing else.
 */
const checkOf = (a: CatalogAction, detail: Detail, kept: string | undefined) =>
  kept !== undefined
    ? { name: a.name, leftOut: kept }
    : {
        name: a.name,
        ...(a.label === null ? {} : { label: a.label }),
        may: a.may,
        description: a.description,
        ...(detail === 'schema' ? { input: a.input } : { fields: fields(a.input) }),
        answer: a.check ?? {},
      }

const CUT: Record<Exclude<Detail, 'schema'>, string> = {
  fields:
    'Cut to fit: each action shows its input’s field names, not its schema. An input the engine refuses comes back from save with the field named.',
  names:
    'Cut to fit: each action shows its name alone. An input the engine refuses comes back from save with the field named.',
}

/** One list's choices as Silas reads them: at most MAX_LIST_CHOICES, and how many more. */
export interface ListOut {
  choices: { id: string; label: string }[]
  more?: number
}

/** A portal's lists (#1352), by the action that answers each, and the ones left out with why. */
export interface PortalLists {
  lists: Record<string, ListOut>
  left: Record<string, string>
  /** The portal's checks (ADR-0088) the owner's consent keeps from Silas, each with why. */
  keptChecks?: Record<string, string>
}

/** What reading a portal's lists needs: which actions are lists, a read, and consent. */
export interface ListReads {
  /** Whether a choice param may name this action: read-only, no input, answering choices. */
  isList: (action: string) => boolean
  /** The action's choices, as the hub's Automations page reads them. */
  choices: (action: string) => Promise<readonly { id: string; label: string }[]>
  /** Why the list may not go to the AI and this turn's door; null when it may (ADR-0036). */
  kept: (action: string, portal: string) => string | null
  log: Logger
}

export const LIST_UNREAD = 'it could not be read now'
export const LIST_CUT = 'cut to fit'
/** Why a list the owner's consent keeps back is left out: where it may not go, never its class. */
export const listKept = (to: string): string =>
  to === 'ai'
    ? 'the owner keeps its kind of data from the AI'
    : 'the owner keeps its kind of data off this chat'

/**
 * A running portal's lists (#1352): each of its actions a choice param may name, read now, the
 * first MAX_LIST_CHOICES choices of each with how many more. A list the owner's consent keeps from
 * the AI or this turn's door, or one that fails, is left out with its name and why. None for a
 * portal that is off, or for core.
 */
export async function portalLists(
  catalog: Catalog,
  portal: string,
  reads: ListReads,
): Promise<PortalLists> {
  const out: PortalLists = { lists: {}, left: {} }
  const entry = catalog.portals.find((p) => p.id === portal && running(p))
  if (entry === undefined) return out
  // A check tells what its portal knows, so the same consent decides whether Silas may see what
  // it asks and answers (ADR-0088): one kept back is listed by its name alone.
  const keptChecks: Record<string, string> = {}
  for (const a of entry.actions) {
    if (a.check === undefined) continue
    const kept = reads.kept(a.name, entry.id)
    if (kept !== null) keptChecks[a.name] = kept
  }
  if (Object.keys(keptChecks).length > 0) out.keptChecks = keptChecks
  const names = entry.actions
    .filter((a) => a.automatable && reads.isList(a.name))
    .map((a) => a.name)
  const read = await Promise.all(
    names.map(async (name) => {
      const kept = reads.kept(name, entry.id)
      if (kept !== null) return { name, why: kept }
      try {
        return { name, choices: await reads.choices(name) }
      } catch (err) {
        // The action and the error's name only: a message could quote the list.
        reads.log.info({ action: name, error: (err as Error).name }, 'a list was not read')
        return { name, why: LIST_UNREAD }
      }
    }),
  )
  for (const r of read) {
    if ('why' in r) {
      out.left[r.name] = r.why
      continue
    }
    const choices = r.choices.slice(0, MAX_LIST_CHOICES).map((c) => ({ id: c.id, label: c.label }))
    const more = r.choices.length - choices.length
    out.lists[r.name] = { choices, ...(more > 0 ? { more } : {}) }
  }
  return out
}

const running = (p: PortalEntry): boolean => p.on && p.state !== 'off'

/** What Silas reads of the catalog: the kinds and the portals, or the kinds and one portal. */
export function catalogRead(catalog: Catalog, portal?: string, lists?: PortalLists): unknown {
  const live = catalog.portals.filter(running)
  if (portal === undefined) {
    const portals = Object.fromEntries(
      live
        .map((p) => {
          const may = p.actions.filter((a) => a.automatable)
          const checks = may.filter((a) => a.check !== undefined).length
          const actions = may.length - checks
          const counts = { name: p.name, events: p.events.length, actions }
          return [p.id, checks === 0 ? counts : { ...counts, checks }] as const
        })
        .filter(([, p]) => p.events > 0 || p.actions > 0 || 'checks' in p),
    )
    const answer = {
      kinds: catalog.automation,
      portals,
      note: `Pass portal for one portal's event topics, alerts, actions, checks and lists, with the kinds again; "${CORE}" for core's own events. A portal with checks can answer a check condition.`,
    }
    if (size(answer) <= CATALOG_RESULT_CHARS) return answer
    // The kinds are never cut (a spec can't be written without them): the portals go to their
    // ids, and then to as many ids as fit, with what was left out said.
    const ids = Object.keys(portals)
    const cut = (kept: readonly string[]) => ({
      ...answer,
      portals: kept,
      note: `${answer.note} Cut to fit: the portals are ids alone${kept.length < ids.length ? `, and ${String(ids.length - kept.length)} more are left out` : ''}.`,
    })
    let kept = ids
    while (kept.length > 0 && size(cut(kept)) > CATALOG_RESULT_CHARS) kept = kept.slice(0, -1)
    return cut(kept)
  }
  if (portal === CORE) {
    return { kinds: catalog.automation, portal: CORE, events: catalog.coreEvents.map(eventOf) }
  }
  const entry = live.find((p) => p.id === portal)
  if (entry === undefined) {
    const ids = live.map((p) => p.id).join(', ')
    throw new ActionError(
      'not_found',
      `No running portal "${portal}". Running: ${ids === '' ? 'none' : ids}.`,
      404,
    )
  }
  // A check is listed apart (ADR-0088): a condition asks it, an action never needs to call it.
  const automatable = entry.actions.filter((a) => a.automatable)
  const may = automatable.filter((a) => a.check === undefined)
  const checks = automatable.filter((a) => a.check !== undefined)
  const left = { ...lists?.left }
  const build = (detail: Detail, actions: number, kept: Record<string, ListOut>) => ({
    // Never cut: a spec can't be written without them.
    kinds: catalog.automation,
    portal: entry.id,
    name: entry.name,
    events: entry.events.map(eventOf),
    alerts: entry.alerts,
    actions: may.slice(0, actions).map((a) => actionOf(a, detail)),
    checks: checks.map((a) => checkOf(a, detail, lists?.keptChecks?.[a.name])),
    lists: kept,
    ...(Object.keys(left).length === 0 ? {} : { listsLeftOut: left }),
    ...(detail === 'schema'
      ? {}
      : {
          note:
            actions < may.length
              ? `${CUT[detail]} ${String(may.length - actions)} more actions are left out.`
              : CUT[detail],
        }),
  })
  const all = lists?.lists ?? {}
  for (const detail of ['schema', 'fields', 'names'] as const) {
    const answer = build(detail, may.length, all)
    if (size(answer) <= CATALOG_PORTAL_CHARS) return answer
  }
  // Even the names are too many: as many lists as fit, then as many actions, and what was cut.
  const each = Object.entries(all)
  const first = (n: number) => Object.fromEntries(each.slice(0, n))
  const fits = (actions: number, n: number) =>
    size(build('names', actions, first(n))) <= CATALOG_PORTAL_CHARS
  let n = each.length
  while (n > 0 && !fits(may.length, n)) {
    n--
    left[each[n]?.[0] ?? ''] = LIST_CUT
  }
  let actions = may.length
  while (actions > 0 && !fits(actions, n)) actions--
  return build('names', actions, first(n))
}
