// The catalog as Silas reads it (#293): what an automation may name, cut to what fits a tool
// result. The whole catalog (#291) carries every action's JSON Schema and is far too large, so
// this is two reads. With no portal: the trigger, condition and action kinds with their fields,
// and which running portals have events or actions to name. With a portal: its event topics and
// their payload's fields, the alerts an `answer` trigger may name, and the actions an automation
// may call, each with the owner's `may` and its input. Declarations only: no param value, no
// portal data, no setting. A portal that is off is left out; no AI.
import { ActionError } from '@silas/sdk'
import type { Catalog, CatalogAction, CatalogEvent } from '../catalog/service.ts'
import type { JsonSchema } from '../plugins/tools.ts'

/** The most a catalog read answers; a longer one is cut in steps, and says what it left out. */
export const CATALOG_RESULT_CHARS = 7000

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

const CUT: Record<Exclude<Detail, 'schema'>, string> = {
  fields:
    'Cut to fit: each action shows its input’s field names, not its schema. An input the engine refuses comes back from draft with the field named.',
  names:
    'Cut to fit: each action shows its name alone. An input the engine refuses comes back from draft with the field named.',
}

/** What Silas reads of the catalog: the kinds and the portals, or one portal's names. */
export function catalogRead(catalog: Catalog, portal?: string): unknown {
  const running = catalog.portals.filter((p) => p.on && p.state !== 'off')
  if (portal === undefined) {
    const portals = Object.fromEntries(
      running
        .map((p) => {
          const actions = p.actions.filter((a) => a.automatable).length
          return [p.id, { name: p.name, events: p.events.length, actions }] as const
        })
        .filter(([, p]) => p.events > 0 || p.actions > 0),
    )
    const answer = {
      kinds: catalog.automation,
      portals,
      note: `Pass portal for one portal's event topics, alerts and actions; "${CORE}" for core's own events.`,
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
  if (portal === CORE) return { portal: CORE, events: catalog.coreEvents.map(eventOf) }
  const entry = running.find((p) => p.id === portal)
  if (entry === undefined) {
    const ids = running.map((p) => p.id).join(', ')
    throw new ActionError(
      'not_found',
      `No running portal "${portal}". Running: ${ids === '' ? 'none' : ids}.`,
      404,
    )
  }
  const may = entry.actions.filter((a) => a.automatable)
  const build = (detail: Detail, actions = may.length) => ({
    portal: entry.id,
    name: entry.name,
    events: entry.events.map(eventOf),
    alerts: entry.alerts,
    actions: may.slice(0, actions).map((a) => actionOf(a, detail)),
    ...(detail === 'schema'
      ? {}
      : {
          note:
            actions < may.length
              ? `${CUT[detail]} ${String(may.length - actions)} more actions are left out.`
              : CUT[detail],
        }),
  })
  for (const detail of ['schema', 'fields', 'names'] as const) {
    const answer = build(detail)
    if (size(answer) <= CATALOG_RESULT_CHARS) return answer
  }
  // Even the names are too many: as many as fit, and how many more there are.
  let actions = may.length
  while (actions > 0 && size(build('names', actions)) > CATALOG_RESULT_CHARS) actions--
  return build('names', actions)
}
