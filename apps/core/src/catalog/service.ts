// The catalog (#291): what every compiled-in portal declares, on or off, and the automation kinds
// the engine accepts, in one read-only answer for Silas, the hub's editor and MCP (#102).
// Declarations only: contracts and their JSON Schemas, the owner's `may` per action and the
// default automations' param values. No portal data, no secrets, no other settings. #106 adds
// each portal's data description ("knows") to the same entries later.
import {
  AUTOMATION_KINDS,
  type AutomationKinds,
  type EventContract,
  type May,
  type PortalStatus,
} from '@silas/sdk'
import type { AutomationEngine, AutomationView } from '../automations/engine.ts'
import { effectiveParams } from '../automations/checks.ts'
import { CORE_EVENT_CONTRACTS } from '../events/core-events.ts'
import { hasMay } from '../masters/masters.ts'
import type { PluginRegistry, PortalDeclarations } from '../plugins/registry.ts'
import { toJsonSchema, type JsonSchema } from '../plugins/tools.ts'
import { automatable } from './targets.ts'

/** `unknown`: a running portal that hasn't reported its state yet. */
export type CatalogState = PortalStatus['state'] | 'off' | 'unknown'

export interface CatalogEvent {
  topic: string
  /** What happened, as a clause after "When" (#1351); absent when the contract has none. */
  label?: string
  description: string
  payload: JsonSchema
}

export interface CatalogAction {
  name: string
  /** The short name the hub shows; null when the contract has none. */
  label: string | null
  description: string
  input: JsonSchema
  mutates: boolean
  tool: boolean
  /** Whether an automation may call it here; `reason` is the engine's refusal when not. */
  automatable: boolean
  reason?: string
  /** The owner's effective `may`; null for an off portal or an action that has none. */
  may: May | null
  /**
   * For a check (ADR-0088), a read a `check` condition may ask: its answer's fields with their
   * types ("boolean", "number", `"a" | "b"`), an optional one with a "?". Absent for any other.
   */
  check?: Record<string, string>
}

/** A check's answer as the catalog shows it: the output's fields and each one's type, in words. */
export function answerFields(output: JsonSchema): Record<string, string> {
  interface Field {
    type?: unknown
    enum?: unknown
    const?: unknown
    anyOf?: unknown
  }
  const s = output as { properties?: Record<string, Field>; required?: unknown }
  const required = new Set(Array.isArray(s.required) ? (s.required as unknown[]) : [])
  const kind = (f: Field): string => {
    if (Array.isArray(f.anyOf)) return (f.anyOf as Field[]).map(kind).join(' | ')
    if (Array.isArray(f.enum)) return f.enum.map((v) => JSON.stringify(v)).join(' | ')
    if (f.const !== undefined) return JSON.stringify(f.const)
    // A nullable field's type is a list: `["number", "null"]` reads "number | null".
    const types = (Array.isArray(f.type) ? (f.type as unknown[]) : [f.type]).map((t) =>
      t === 'integer' ? 'number' : typeof t === 'string' ? t : 'unknown',
    )
    return types.join(' | ')
  }
  return Object.fromEntries(
    Object.entries(s.properties ?? {}).map(([name, f]) => [
      required.has(name) ? name : `${name}?`,
      kind(f),
    ]),
  )
}

export interface CatalogParam {
  name: string
  type: string
  label: string
  /** The value that applies: the owner's that fits, else the default; null with neither. */
  value: unknown
}

export interface CatalogAutomation {
  id: string
  title: string
  description: string
  source: 'default'
  on: boolean
  params: CatalogParam[]
}

export interface PortalEntry {
  id: string
  name: string
  on: boolean
  state: CatalogState
  events: CatalogEvent[]
  actions: CatalogAction[]
  uses: string[]
  listens: string[]
  /** Alert names an `answer` trigger may name (only a running portal's fire). */
  alerts: string[]
  automations: CatalogAutomation[]
}

export interface Catalog {
  portals: PortalEntry[]
  /** Core's own events a trigger may name, such as core.alertAnswered. */
  coreEvents: CatalogEvent[]
  automation: AutomationKinds
}

const eventOf = (e: EventContract): CatalogEvent => ({
  topic: e.topic,
  ...(e.label === undefined ? {} : { label: e.label }),
  description: e.description,
  payload: toJsonSchema(e.payload, 'output'),
})

const byName =
  <T>(key: (t: T) => string) =>
  (a: T, b: T) =>
    key(a).localeCompare(key(b))

export class CatalogService {
  readonly #registry: PluginRegistry
  readonly #statuses: () => Promise<ReadonlyMap<string, PortalStatus>>
  readonly #mayFor: (action: string) => Promise<May>
  readonly #engine: AutomationEngine

  constructor(deps: {
    registry: PluginRegistry
    statuses: () => Promise<ReadonlyMap<string, PortalStatus>>
    mayFor: (action: string) => Promise<May>
    engine: AutomationEngine
  }) {
    this.#registry = deps.registry
    this.#statuses = deps.statuses
    this.#mayFor = deps.mayFor
    this.#engine = deps.engine
  }

  async catalog(): Promise<Catalog> {
    const [statuses, views] = await Promise.all([this.#statuses(), this.#engine.list()])
    const defaults = new Map(views.filter((v) => v.source === 'default').map((v) => [v.id, v]))
    const decls = this.#registry.declarations().sort(byName((d) => d.id))
    const portals = await Promise.all(decls.map((d) => this.#entry(d, statuses, defaults)))
    return { portals, coreEvents: CORE_EVENT_CONTRACTS.map(eventOf), automation: AUTOMATION_KINDS }
  }

  async #entry(
    d: PortalDeclarations,
    statuses: ReadonlyMap<string, PortalStatus>,
    defaults: ReadonlyMap<string, AutomationView>,
  ): Promise<PortalEntry> {
    // An internal action is core's to call alone, so the catalog never lists it (ADR-0036).
    const listed = d.actions.filter((contract) => contract.internal !== true)
    const actions = await Promise.all(
      listed.map(async (contract): Promise<CatalogAction> => {
        const ok = automatable(this.#engine.targets, contract.name)
        const may = d.on && hasMay({ contract }) ? await this.#mayFor(contract.name) : null
        return {
          name: contract.name,
          label: contract.label ?? null,
          description: contract.description,
          input: toJsonSchema(contract.input, 'input'),
          mutates: contract.mutates,
          tool: contract.tool,
          automatable: ok.ok,
          ...(ok.ok ? {} : { reason: ok.reason }),
          may,
          ...(contract.check === true && ok.ok
            ? { check: answerFields(toJsonSchema(contract.output, 'output')) }
            : {}),
        }
      }),
    )
    return {
      id: d.id,
      name: d.name,
      on: d.on,
      state: d.on ? (statuses.get(d.id)?.state ?? 'unknown') : 'off',
      events: d.events.map(eventOf).sort(byName((e) => e.topic)),
      actions: actions.sort(byName((a) => a.name)),
      uses: [...d.uses].sort(),
      listens: [...d.listens].sort(),
      alerts: [...d.alerts].sort(),
      automations: d.automations
        .map((def): CatalogAutomation => {
          // A running portal's view holds the owner's values; an off one's are its defaults.
          const view = d.on ? defaults.get(def.id) : undefined
          const values = view?.values ?? effectiveParams(def.spec, {}).values
          return {
            id: def.id,
            title: def.title,
            description: def.description,
            source: 'default',
            on: view?.on ?? false,
            params: Object.entries(def.spec.params)
              .map(([name, p]) => ({
                name,
                type: p.type,
                label: p.label,
                value: values[name] ?? null,
              }))
              .sort(byName((p) => p.name)),
          }
        })
        .sort(byName((a) => a.id)),
    }
  }
}
