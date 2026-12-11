// A portal master (ADR-0025): the charter a plugin declares in its manifest. It is data only, so
// widgets and the hub read it too; the two hooks that go with it (`knows.dailyLine` and
// `knows.met`) are code, in definePlugin(). Silas is the only part that thinks: a master never
// calls AI and never talks to another master. The plugin ships defaults; the owner's values
// (wants, `may`, nudge and memory switches) live in the home's settings, never here.
import { z } from 'zod'
import { dataEntryProblems, type DataEntry } from './data-catalog.ts'
import { nudgeProblems, type MasterNudge } from './nudge.ts'

/** The owner's permission for one action, on top of its `mutates`. */
export const MAY_LEVELS = ['auto', 'ask', 'never'] as const
export type May = (typeof MAY_LEVELS)[number]

/** The longest daily line a portal may give (`knows.dailyLine`). */
export const MAX_DAILY_LINE_CHARS = 140
/** How long `dailyLine` and `met` may take, like `terms`: a late hook is left out. */
export const MASTER_HOOK_TIMEOUT_MS = 1_000
/** The longest nudge title, check-in label, catalog entry or want description. */
export const MAX_MASTER_TEXT_CHARS = 120
/** The most nudges and catalog entries a master may list. */
export const MAX_MASTER_ITEMS = 20

/**
 * An end-of-day check-in: it never sends on its own; the evening wrap-up offers it as a button
 * (#147) that runs one of the plugin's own Telegram commands (ADR-0014). Nudges (#145) sit
 * beside them in `nudges` (nudge.ts).
 */
export interface MasterCheckIn {
  /** "<plugin id>.<name>". */
  name: string
  title: string
  checkIn: { label: string; command: string }
}

/** Whether an entry of a master's `nudges` is an end-of-day check-in rather than a nudge. */
export const isCheckIn = (n: MasterCheckIn | MasterNudge): n is MasterCheckIn => 'checkIn' in n

export interface PortalMaster {
  /**
   * What the portal knows besides its daily line: `catalog`, up to 20 prose lines Silas reads in
   * its prompt; `data`, the data catalog (#106): one structured entry per table it keeps, with
   * no cap (data-catalog.ts).
   */
  knows?: { catalog?: readonly string[]; data?: readonly DataEntry[] }
  /**
   * Goals, as a zod object. Each field is a number, a switch, an enum or a time of day
   * ("HH:MM"), with a `.describe()`, and defaults to "no goal" (`null` or off).
   */
  wants?: z.ZodObject
  /** Always empty: a default automation goes in `definePlugin({ automations })` (#109). */
  watches?: readonly []
  /** Nudges (#145) and end-of-day check-ins, shipped off; the owner switches them on. */
  nudges?: readonly (MasterCheckIn | MasterNudge)[]
  /**
   * The plugin's own actions: `auto` runs, `ask` waits for the owner's OK in a turn Silas starts,
   * `never` is never offered or run. Unlisted: a read is `auto`, a write `ask`. A write never
   * ships as `auto` (AGENTS.md rule 12); only the owner can make it one.
   */
  may?: Readonly<Record<string, May>>
  /**
   * Whether memory facts may be filed under the portal (#150), whose outcomes count (#146), and
   * whether core may ask once when a portal used most days goes quiet (#513; needs
   * `knows.active`).
   */
  learns?: { memory: boolean; outcomes: readonly string[]; quiet?: boolean }
}

export function defineMaster(master: PortalMaster): PortalMaster {
  return master
}

/** What `may` falls back to for an action the master doesn't list. */
export const defaultMay = (mutates: boolean): May => (mutates ? 'ask' : 'auto')

/** A wants field with its wrappers (default, nullable, optional) taken off. */
function inner(field: z.ZodType): z.ZodType {
  let f = field
  for (;;) {
    const def = f._zod.def as { type: string; innerType?: z.ZodType }
    if (def.innerType === undefined) return f
    f = def.innerType
  }
}

/** A wants field's `.describe()`, wherever in its wrappers it was called. */
export function describedAs(field: z.ZodType): string | undefined {
  let f = field
  for (;;) {
    if (f.description !== undefined) return f.description
    const def = f._zod.def as { innerType?: z.ZodType }
    if (def.innerType === undefined) return undefined
    f = def.innerType
  }
}

/** What kind of goal a wants field holds, for the hub's form; null for a shape it can't hold. */
export function wantKind(
  field: z.ZodType,
): { kind: 'number' | 'switch' | 'time' } | { kind: 'enum'; options: string[] } | null {
  const f = inner(field)
  const type = (f._zod.def as { type: string }).type
  if (type === 'number') return { kind: 'number' }
  if (type === 'boolean') return { kind: 'switch' }
  if (type === 'enum') return { kind: 'enum', options: (f as z.ZodEnum).options.map(String) }
  if (type === 'string' && isTimeField(field)) return { kind: 'time' }
  return null
}

const isTimeField = (f: z.ZodType): boolean =>
  f.safeParse('07:30').success && !f.safeParse('7.30 pm').success

const isOneLine = (s: unknown): boolean =>
  typeof s === 'string' && s.trim() !== '' && s.length <= MAX_MASTER_TEXT_CHARS && !/[\r\n]/.test(s)

/**
 * Problems with a master, for core's startup check and `pnpm check`: `may` names only the
 * plugin's own actions and ships no write as `auto`; nudges and check-ins carry the plugin's
 * prefix, a check-in runs one of its commands and a nudge passes nudgeProblems(); watches stay
 * empty; every want is described and defaults to no goal.
 */
export function masterProblems(
  id: string,
  master: PortalMaster,
  own: {
    actions: readonly { name: string; mutates: boolean }[]
    commands: readonly string[]
    /** The plugin's own event topics, for a nudge's `resolveOn`; else only its prefix is checked. */
    events?: readonly string[]
    /** Whether the plugin has `knows.active`, for `learns.quiet`; unchecked when not given. */
    active?: boolean
  },
): string[] {
  const problems: string[] = []
  const actions = new Map(own.actions.map((a) => [a.name, a.mutates]))
  for (const [name, level] of Object.entries(master.may ?? {})) {
    if (!actions.has(name)) problems.push(`master "may" names "${name}", not one of its actions`)
    else if (!(MAY_LEVELS as readonly string[]).includes(level)) {
      problems.push(`master "may" for "${name}" must be auto, ask or never`)
    } else if (level === 'auto' && actions.get(name) === true) {
      problems.push(`master "may" ships the write "${name}" as auto; writes ship as ask`)
    }
  }
  // Typed empty, but a plugin built against a later SDK could still list some.
  const watches: readonly unknown[] = master.watches ?? []
  if (watches.length > 0) {
    problems.push(
      'master "watches" stays empty: a default automation goes in definePlugin({ automations })',
    )
  }
  const nudges = master.nudges ?? []
  if (nudges.length > MAX_MASTER_ITEMS) problems.push('master "nudges" lists too many')
  const names = new Set<string>()
  const shape = (master.wants instanceof z.ZodObject ? master.wants.shape : {}) as Record<
    string,
    z.ZodType
  >
  const wantKinds = new Map(Object.entries(shape).map(([f, s]) => [f, wantKind(s)?.kind ?? null]))
  for (const n of nudges) {
    if (!n.name.startsWith(`${id}.`)) problems.push(`nudge "${n.name}" must start with "${id}."`)
    if (names.has(n.name)) problems.push(`nudge "${n.name}" is listed twice`)
    names.add(n.name)
    if (!isCheckIn(n)) {
      if (!isOneLine(n.title)) {
        problems.push(
          `nudge "${n.name}": the title is one line, ${String(MAX_MASTER_TEXT_CHARS)} characters at most`,
        )
      }
      const events = own.events === undefined ? {} : { events: own.events }
      problems.push(...nudgeProblems(id, n, { wants: wantKinds, ...events }, MAX_MASTER_TEXT_CHARS))
      continue
    }
    if (!isOneLine(n.title) || !isOneLine(n.checkIn.label)) {
      problems.push(
        `nudge "${n.name}": title and label are one line, ${String(MAX_MASTER_TEXT_CHARS)} characters at most`,
      )
    }
    if (!own.commands.includes(n.checkIn.command)) {
      problems.push(`nudge "${n.name}" runs "/${n.checkIn.command}", not one of its commands`)
    }
  }
  for (const o of master.learns?.outcomes ?? []) {
    if (!names.has(o)) problems.push(`master "learns" tracks "${o}", not one of its nudges`)
  }
  if (master.learns?.quiet === true && own.active === false) {
    problems.push('master "learns.quiet" needs the plugin\'s knows.active')
  }
  const catalog = master.knows?.catalog ?? []
  if (catalog.length > MAX_MASTER_ITEMS || !catalog.every(isOneLine)) {
    problems.push(
      `master "knows.catalog" holds at most ${String(MAX_MASTER_ITEMS)} one-line entries`,
    )
  }
  // The data catalog's entries (#106): their shape here; that every table and tool has one is
  // `pnpm check`'s (scripts/lib/check-plugins.ts).
  const data: unknown = master.knows?.data
  if (data !== undefined && !Array.isArray(data))
    problems.push('master "knows.data" must be a list')
  else if (data !== undefined) {
    problems.push(...dataEntryProblems(id, data as readonly DataEntry[], [...actions.keys()]))
  }
  const wants = master.wants
  if (wants === undefined) return problems
  if (!(wants instanceof z.ZodObject)) return [...problems, 'master "wants" must be a z.object()']
  const shipped = wants.safeParse({})
  if (!shipped.success) problems.push('master "wants": every field needs a default')
  for (const [field, schema] of Object.entries(shape)) {
    if (!isOneLine(describedAs(schema))) {
      problems.push(
        `want "${field}" needs a .describe() of one line, ${String(MAX_MASTER_TEXT_CHARS)} characters at most`,
      )
    }
    if (wantKind(schema) === null) {
      problems.push(`want "${field}" must be a number, a switch, an enum or a time of day (HH:MM)`)
    }
    const value = shipped.success ? shipped.data[field] : undefined
    if (shipped.success && value !== null && value !== false) {
      problems.push(`want "${field}" must default to no goal (null or off)`)
    }
  }
  return problems
}
