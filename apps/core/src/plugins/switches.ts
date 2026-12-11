// Which portals are on in this home (#201). The owner's choices are `settings` rows (owner
// "portals", key = the plugin's id, value { on }). A portal nobody switched is on, unless it's
// devOnly: those are off until switched on for the home, or while SILAS_DEV_PLUGINS is set; or
// offByDefault: those are off in every home, dev ones included, until switched on.
//
// Core reads the switches once, as it starts, and loads only the portals that are on: an off one
// gets no jobs, tools, commands, alerts, events or routes, and no body (GET /v1/plugins lists it
// only under `off`, so the console's rail leaves it out and the shell opens none). A change made
// while core runs (the hub, `cli plugins enable|disable`) is seen by watchSwitches, which asks
// core to restart, so the portals that run, and the rail, follow it. Switching off never touches
// a portal's tables, files or settings.
import type { PluginDef } from '@silas/sdk'
import { fileURLToPath } from 'node:url'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { hasTable, type Db } from '../db/client.ts'
import { DatabaseNewerError, MigrationChangedError, planMigrations } from '../db/migrate.ts'
import { settings } from '../db/schema/core.ts'
import type { Logger } from '../log.ts'
import { RESERVED_IDS } from './registry.ts'

const OWNER = 'portals'

const Choice = z.object({ on: z.boolean() })

/** One compiled-in portal and whether it's on in this home. */
export interface PortalState {
  id: string
  name: string
  description: string
  devOnly: boolean
  experimental: string | null
  /** On in this home: the owner's choice, or the default. */
  on: boolean
  /** The owner's choice; null while it follows the default. */
  chosen: boolean | null
}

/**
 * A switch that can't be made: core's own id, no such portal, or one whose migrations this build
 * can't apply to the database (it's newer, or a migration changed).
 */
export class PortalSwitchError extends Error {
  override name = 'PortalSwitchError'
  readonly code: 'core' | 'unknown' | 'migrations'

  constructor(code: 'core' | 'unknown' | 'migrations', message: string) {
    super(message)
    this.code = code
  }
}

/**
 * Whether a portal no one has switched is on: all are, but devOnly ones only in dev, and
 * offByDefault ones never (ADR-0034 decision 4).
 */
export const onByDefault = (def: PluginDef, devPlugins: boolean): boolean =>
  def.manifest.offByDefault !== true && (def.manifest.devOnly !== true || devPlugins)

/**
 * The owner's choices by plugin id. None before core's first start has made the settings table,
 * and a row that doesn't read as { on } counts as no choice.
 */
export async function readChoices(db: Db): Promise<Map<string, boolean>> {
  if (!hasTable(db, 'settings')) return new Map()
  const rows = await db.orm
    .select({ key: settings.key, value: settings.value })
    .from(settings)
    .where(eq(settings.owner, OWNER))
  const choices = new Map<string, boolean>()
  for (const { key, value } of rows) {
    const choice = Choice.safeParse(value)
    if (choice.success) choices.set(key, choice.data.on)
  }
  return choices
}

const stateOf = (def: PluginDef, chosen: boolean | null, devPlugins: boolean): PortalState => ({
  id: def.manifest.id,
  name: def.manifest.name,
  description: def.manifest.description,
  devOnly: def.manifest.devOnly === true,
  experimental: def.manifest.experimental ?? null,
  on: chosen ?? onByDefault(def, devPlugins),
  chosen,
})

/** Each portal with these choices (none: every one follows its default), in plugin order. */
export const portalStates = (
  plugins: readonly PluginDef[],
  choices: ReadonlyMap<string, boolean>,
  devPlugins: boolean,
): PortalState[] =>
  plugins.map((def) => stateOf(def, choices.get(def.manifest.id) ?? null, devPlugins))

/** The compiled-in portals' switches in one data home. */
export class PortalSwitches {
  readonly #db: Db
  readonly #plugins: readonly PluginDef[]
  readonly #devPlugins: boolean

  constructor(db: Db, plugins: readonly PluginDef[], devPlugins: boolean) {
    this.#db = db
    this.#plugins = plugins
    this.#devPlugins = devPlugins
  }

  /** The compiled-in portal with this id; core's own ids and unknown ones throw. */
  portal(id: string): PluginDef {
    const def = this.#plugins.find((p) => p.manifest.id === id)
    if (def !== undefined) return def
    throw RESERVED_IDS.has(id)
      ? new PortalSwitchError('core', `"${id}" is part of core, so it is always on.`)
      : new PortalSwitchError('unknown', `No portal "${id}".`)
  }

  /** Every compiled-in portal, in plugin order, with its switch. */
  async list(): Promise<PortalState[]> {
    return portalStates(this.#plugins, await readChoices(this.#db), this.#devPlugins)
  }

  /** The portals that are on, in plugin order. */
  async on(): Promise<PluginDef[]> {
    const on = new Set((await this.list()).filter((s) => s.on).map((s) => s.id))
    return this.#plugins.filter((p) => on.has(p.manifest.id))
  }

  /**
   * The portals that are off, as GET /v1/plugins lists them for the console (#617), in plugin
   * order: devOnly ones only while SILAS_DEV_PLUGINS is set, so a real home never lists the dev
   * examples.
   */
  async off(): Promise<PluginDef[]> {
    const off = new Set(
      (await this.list()).filter((s) => !s.on && (!s.devOnly || this.#devPlugins)).map((s) => s.id),
    )
    return this.#plugins.filter((p) => off.has(p.manifest.id))
  }

  /**
   * Switches one portal on or off for this home. Core applies it at its next start; a running
   * core restarts by itself (watchSwitches). Nothing of the portal's data changes.
   */
  async set(id: string, on: boolean, at = new Date()): Promise<PortalState> {
    const def = this.portal(id)
    // Switching on runs its pending migrations at the next start: one this build can't apply
    // would stop core from starting, so it's refused now.
    if (on && def.migrations !== null) {
      try {
        await planMigrations(this.#db.sqlite, [{ owner: id, dir: fileURLToPath(def.migrations) }])
      } catch (err) {
        if (!(err instanceof DatabaseNewerError || err instanceof MigrationChangedError)) throw err
        throw new PortalSwitchError(
          'migrations',
          `The ${def.manifest.name} portal can't be switched on with this build: ${err.message}`,
        )
      }
    }
    const value = { on }
    const updatedAt = at.toISOString()
    await this.#db.orm
      .insert(settings)
      .values({ owner: OWNER, key: id, value, updatedAt })
      .onConflictDoUpdate({ target: [settings.owner, settings.key], set: { value, updatedAt } })
    return stateOf(def, on, this.#devPlugins)
  }
}

/**
 * Watches the switches while core runs. Once the portals that should be on have differed from
 * the ones this core loaded for `settleMs`, `onChange` runs, once. The wait lets a few quick
 * changes restart core once, and switching back within it restarts nothing. Returns the stop.
 */
export function watchSwitches(opts: {
  switches: PortalSwitches
  /** The ids of the portals this core loaded. */
  running: ReadonlySet<string>
  everyMs: number
  settleMs: number
  log: Logger
  onChange: () => void
}): () => void {
  let since: number | null = null
  let stopped = false
  let busy = false
  const tick = async () => {
    const want = new Set((await opts.switches.on()).map((p) => p.manifest.id))
    const same = want.size === opts.running.size && [...want].every((id) => opts.running.has(id))
    if (stopped) return
    if (same) {
      since = null
      return
    }
    since ??= Date.now()
    if (Date.now() - since < opts.settleMs) return
    stop()
    opts.onChange()
  }
  const timer = setInterval(() => {
    if (busy || stopped) return
    busy = true
    tick().then(
      () => {
        busy = false
      },
      (err: unknown) => {
        busy = false
        opts.log.warn({ err }, "couldn't read the portal switches")
      },
    )
  }, opts.everyMs)
  timer.unref()
  const stop = () => {
    stopped = true
    clearInterval(timer)
  }
  return stop
}
