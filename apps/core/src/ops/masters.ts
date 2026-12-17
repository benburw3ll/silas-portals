// `cli masters list|show|set` (ADR-0025): each portal master's values, the same ones /v1/masters
// changes. Only the owner runs these; a running core reads a change at its next message.
import type { PluginDef } from '@silas/sdk'
import { pino } from 'pino'
import { AssistantStore } from '../assistant/store.ts'
import type { Config } from '../config.ts'
import type { Db } from '../db/client.ts'
import { CORE_ACTION_CONTRACTS } from '../masters/core-actions.ts'
import {
  MasterPatch,
  MasterSettingError,
  MasterStore,
  type MasterView,
} from '../masters/masters.ts'
import { PLUGINS } from '../plugins/plugins.gen.ts'
import { PortalSwitches } from '../plugins/switches.ts'
import { ProfileStore } from '../profile/store.ts'
import { dayKey } from '../time.ts'
import { CliError, withDatabase } from './database.ts'

async function open(db: Db, config: Config, plugins: readonly PluginDef[]) {
  const on = await new PortalSwitches(db, plugins, config.devPlugins).on()
  const store = await MasterStore.open(db)
  // Only the tool switch-offs are read here and nothing is written, so no day is needed: the day
  // only fills in a rule's missing `added` date, which lasts only if the settings are written.
  const tools = (await AssistantStore.open(db, pino({ level: 'silent' }), () => '')).get().tools
  const off = new Set(Object.keys(tools))
  const mastered = on.filter((p) => p.manifest.master !== undefined)
  const find = (id: string): PluginDef => {
    const p = mastered.find((x) => x.manifest.id === id)
    if (p === undefined)
      throw new CliError(`No portal master "${id}". "cli masters list" lists them.`)
    return p
  }
  return { store, off, mastered, find }
}

export function listMasters(
  config: Config,
  plugins: readonly PluginDef[] = PLUGINS,
): Promise<MasterView[]> {
  return withDatabase(config, async (db) => {
    const { store, off, mastered } = await open(db, config, plugins)
    return mastered.map((p) => store.view(p, off, CORE_ACTION_CONTRACTS))
  })
}

export function showMaster(
  config: Config,
  id: string,
  plugins: readonly PluginDef[] = PLUGINS,
): Promise<MasterView> {
  return withDatabase(config, async (db) => {
    const { store, off, find } = await open(db, config, plugins)
    return store.view(find(id), off, CORE_ACTION_CONTRACTS)
  })
}

export function setMaster(
  config: Config,
  id: string,
  args: readonly string[],
  plugins: readonly PluginDef[] = PLUGINS,
): Promise<MasterView> {
  const patch = MasterPatch.safeParse(parseMasterArgs(args))
  if (!patch.success) throw new CliError(patch.error.issues[0]?.message ?? 'Invalid change.')
  return withDatabase(config, async (db) => {
    const { store, off, find } = await open(db, config, plugins)
    const plugin = find(id)
    try {
      await store.update(plugin, patch.data)
      // The owner's choice replaces a stored tool switch-off, as in the hub.
      const changed = Object.keys(patch.data.may ?? {})
      // This store may write, so its day is the owner's, in the home's zone (as core's own).
      const log = pino({ level: 'silent' })
      const profile = await ProfileStore.open(db, log)
      const assistant = await AssistantStore.open(db, log, () =>
        dayKey(new Date(), profile.timeZone()),
      )
      const tools = assistant.get().tools
      if (changed.some((name) => name in tools)) {
        await assistant.update({
          tools: Object.fromEntries(Object.entries(tools).filter(([k]) => !changed.includes(k))),
        })
      }
    } catch (err) {
      if (err instanceof MasterSettingError) throw new CliError(err.message)
      throw err
    }
    const cleared = Object.keys(patch.data.may ?? {})
    return store.view(
      plugin,
      new Set([...off].filter((k) => !cleared.includes(k))),
      CORE_ACTION_CONTRACTS,
    )
  })
}

const value = (raw: string): unknown => {
  if (raw === 'null' || raw === 'default') return null
  if (raw === 'on' || raw === 'true') return true
  if (raw === 'off' || raw === 'false') return false
  const n = Number(raw)
  return raw !== '' && Number.isFinite(n) ? n : raw
}

/** What takes a nudge's room back out. */
const NO_ROOM: ReadonlySet<string> = new Set(['none', 'null', 'default'])

/**
 * A nudge's own setting in "nudge.<plugin>.<name>.lock" or "….room" (#145); a key with one dot
 * left, such as "nudge.example.lock", is the nudge named "example.lock" itself. A nudge's name has
 * exactly one dot (masterProblems), so the two can't be confused.
 */
type NudgeField = 'on' | 'lock' | 'room' | 'addLight' | 'removeLight'

function nudgeKey(key: string): { name: string; field: NudgeField } {
  const m = /^(.+\..+)\.(lock|room|addLight|removeLight)$/.exec(key)
  return m === null ? { name: key, field: 'on' } : { name: m[1] ?? key, field: m[2] as NudgeField }
}

/**
 * "want.<field>=<value>", "may.<action>=auto|ask|never|default", "nudge.<name>=on|off",
 * "nudge.<name>.lock=on|off", "nudge.<name>.room=<id>|none", "nudge.<name>.addLight=<id>" and
 * "nudge.<name>.removeLight=<id>" (one light at a time, never a whole list; one light, one rule,
 * ADR-0037) and "memory=on|off|default" as a change; "null" or "default" takes the owner's value
 * back out.
 */
export function parseMasterArgs(args: readonly string[]): MasterPatch {
  interface NudgeChange {
    on?: unknown
    lock?: { on?: unknown; room?: unknown; addLight?: unknown; removeLight?: unknown }
  }
  const patch: {
    wants?: Record<string, unknown>
    may?: Record<string, unknown>
    nudges?: Record<string, NudgeChange>
    memory?: unknown
  } = {}
  for (const arg of args) {
    const m = /^(want|may|nudge)\.([^=]+)=(.*)$|^(memory)=(.*)$/.exec(arg)
    if (m === null)
      throw new CliError(`"${arg}" isn't want.<field>=, may.<action>=, nudge.<name>= or memory=.`)
    const [, part, key = '', raw = '', memory, memoryRaw = ''] = m
    if (memory !== undefined) patch.memory = value(memoryRaw)
    else if (part === 'want') patch.wants = { ...patch.wants, [key]: value(raw) }
    else if (part === 'may') {
      // "null" takes the value back out as "default" does, as the doc above says.
      const may = raw === 'default' || raw === 'null' ? null : raw
      patch.may = { ...patch.may, [key]: may }
    } else {
      const { name, field } = nudgeKey(key)
      const was = patch.nudges?.[name] ?? {}
      const change: NudgeChange =
        field === 'on'
          ? { ...was, on: value(raw) }
          : field === 'lock'
            ? { ...was, lock: { ...was.lock, on: value(raw) } }
            : field === 'addLight' || field === 'removeLight'
              ? { ...was, lock: { ...was.lock, [field]: raw } }
              : { ...was, lock: { ...was.lock, room: NO_ROOM.has(raw) ? null : raw } }
      patch.nudges = { ...patch.nudges, [name]: change }
    }
  }
  return patch as MasterPatch
}

/** One master as lines for the terminal; `full` adds every action and want. */
export function formatMaster(v: MasterView, full = false): string[] {
  const goals = v.wants.filter((w) => w.value !== null && w.value !== false)
  const asks = v.may.filter((a) => a.may === 'ask').length
  const never = v.may.filter((a) => a.may === 'never').length
  const head = `${v.id}  ${String(goals.length)} goals set, ${String(asks)} ask, ${String(never)} never, memory ${v.memory ? 'on' : 'off'}`
  if (!full) return [head]
  return [
    head,
    ...v.wants.map((w) => `  want.${w.field}=${String(w.value)}  (${w.describe})`),
    ...v.may.map((a) => `  may.${a.action}=${a.may}${a.mutates ? '  (writes)' : ''}`),
    ...v.nudges.flatMap((n) => [
      `  nudge.${n.name}=${n.on ? 'on' : 'off'}  (${n.title})`,
      ...(n.lockStep
        ? [
            `  nudge.${n.name}.lock=${n.lock.on ? 'on' : 'off'}`,
            `  nudge.${n.name}.room=${n.lock.room ?? 'none'}`,
            `  nudge.${n.name}.lights=${n.lock.lights.length === 0 ? 'none' : n.lock.lights.join(',')}`,
          ]
        : []),
    ]),
  ]
}
