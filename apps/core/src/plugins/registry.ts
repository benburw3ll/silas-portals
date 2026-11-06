// Checks the compiled-in plugins once, at startup, and indexes their actions, events and jobs.
// Anything inconsistent (a duplicate name, a name outside the plugin's prefix, an input that
// isn't an object) stops core from starting, so it shows up in dev and CI, not at call time.
import { fileURLToPath } from 'node:url'
import {
  COMMAND_NAME,
  isNamedEvent,
  masterProblems,
  namedEventProblems,
  ownerOf,
  PLUGIN_ID,
  SDK_API_VERSION,
  type ActionImpl,
  type AlertDef,
  type CommandDef,
  type EventContract,
  type JobDef,
  type PluginDef,
} from '@silas/sdk'
import { z } from 'zod'
import type { MigrationSource } from '../db/migrate.ts'
import { actionSchemas } from './tools.ts'

/**
 * Ids for core's own names ("core.backup"), the v0.1 bridge ("legacy.<tool>") and the assistant
 * and Telegram, which are part of core (ADR-0011). A plugin's secrets are named "<id>.<name>"
 * (ADR-0016), so "anthropic" is reserved too: core's Claude keys live under it. "ai" holds core's
 * AI settings (the caps). "masters" holds the owner's values for the portal masters (ADR-0025).
 */
export const RESERVED_IDS: ReadonlySet<string> = new Set([
  'core',
  'legacy',
  'assistant',
  'telegram',
  'anthropic',
  'ai',
  'masters',
])

/** Telegram commands core answers itself (telegram/dispatch.ts), so no plugin may take them. */
export const CORE_COMMANDS: ReadonlySet<string> = new Set([
  'start',
  'help',
  'ask',
  'think',
  'reset',
  'rules',
  'day',
])

/** A plugin's Telegram command, with the plugin it belongs to. */
export interface PluginCommand {
  readonly pluginId: string
  readonly def: CommandDef
}

export class PluginError extends Error {
  override name = 'PluginError'
}

/** What a caller is told when it reaches a portal that's switched off in this home (#201). */
export const portalOffMessage = ({ manifest }: PluginDef): string =>
  `The ${manifest.name} portal is off. Switch it on on the hub's Widgets page to use it.`

export class PluginRegistry {
  readonly plugins: readonly PluginDef[]
  readonly #actions = new Map<string, ActionImpl>()
  readonly #events = new Map<string, EventContract>()
  readonly #jobs = new Map<string, JobDef>()
  readonly #commands = new Map<string, PluginCommand>()
  readonly #alerts = new Map<string, AlertDef>()
  readonly #off = new Map<string, PluginDef>()
  readonly #offCommands = new Map<string, PluginDef>()

  /**
   * `plugins` are the ones that run. `off` are compiled in but switched off in this home (#201):
   * none of their code runs, and they're known only so a caller can be told they're off. Core
   * first checks every compiled-in plugin, on or off, in a registry of its own.
   */
  constructor(plugins: readonly PluginDef[], off: readonly PluginDef[] = []) {
    this.plugins = plugins
    for (const def of off) {
      this.#off.set(def.manifest.id, def)
      for (const { command } of def.commands) this.#offCommands.set(command, def)
    }
    const ids = new Set<string>()
    const ports = new Map<number, string>()
    for (const { manifest, actions, events, jobs, commands, alerts } of plugins) {
      const { id } = manifest
      const fail = (problem: string): never => {
        throw new PluginError(`Plugin "${id}": ${problem}`)
      }
      const own = (kind: string, name: string, index: Map<string, unknown>) => {
        if (ownerOf(name) !== id) fail(`${kind} "${name}" must start with "${id}."`)
        if (index.has(name)) fail(`${kind} "${name}" is defined twice`)
      }

      if (!PLUGIN_ID.test(id) || RESERVED_IDS.has(id)) fail('the id is invalid or reserved')
      if (ids.has(id)) fail('another plugin has the same id')
      ids.add(id)
      if (manifest.apiVersion !== SDK_API_VERSION) {
        fail(`it targets plugin API ${manifest.apiVersion}, but core implements ${SDK_API_VERSION}`)
      }
      for (const port of manifest.callbackPorts ?? []) {
        if (!Number.isInteger(port) || port < 1024 || port > 65535) {
          fail(`callback port ${String(port)} must be a whole number from 1024 to 65535`)
        }
        const taken = ports.get(port)
        if (taken !== undefined) {
          fail(
            taken === id
              ? `callback port ${String(port)} is listed twice`
              : `callback port ${String(port)} is already "${taken}"'s`,
          )
        }
        ports.set(port, id)
      }

      for (const action of actions) {
        const { name, input } = action.contract
        own('action', name, this.#actions)
        if (!(input instanceof z.ZodObject)) fail(`action "${name}" must take a z.object() input`)
        try {
          actionSchemas(action.contract)
        } catch (err) {
          fail(`action "${name}" has a schema JSON Schema can't express (${String(err)})`)
        }
        this.#actions.set(name, action)
      }
      for (const event of events) {
        own('event', event.topic, this.#events)
        // Named events carry ids, numbers, switches, enums and times only (ADR-0026, #205).
        if (isNamedEvent(event.topic)) {
          const problems = namedEventProblems(event)
          if (problems.length > 0) fail(problems.join('; '))
        }
        this.#events.set(event.topic, event)
      }
      for (const job of jobs) {
        own('job', job.name, this.#jobs)
        this.#jobs.set(job.name, job)
      }
      for (const def of commands) {
        const name = def.command
        if (!COMMAND_NAME.test(name)) fail(`command "/${name}" is not a valid Telegram command`)
        if (CORE_COMMANDS.has(name)) fail(`command "/${name}" is core's own`)
        const taken = this.#commands.get(name)
        if (taken !== undefined) {
          fail(
            taken.pluginId === id
              ? `command "/${name}" is defined twice`
              : `command "/${name}" is already "${taken.pluginId}"'s`,
          )
        }
        this.#commands.set(name, { pluginId: id, def })
      }
      for (const alert of alerts) {
        own('alert', alert.name, this.#alerts)
        this.#alerts.set(alert.name, alert)
      }
      if (manifest.master !== undefined) {
        const problems = masterProblems(id, manifest.master, {
          actions: actions.map((a) => ({ name: a.contract.name, mutates: a.contract.mutates })),
          commands: commands.map((c) => c.command),
        })
        if (problems.length > 0) fail(problems.join('; '))
      }
    }
  }

  /** The compiled-in plugin with this id, when it's switched off in this home. */
  offPlugin(id: string): PluginDef | undefined {
    return this.#off.get(id)
  }

  /** The switched-off plugin whose Telegram command this is, if one's is. */
  offCommand(name: string): PluginDef | undefined {
    return this.#commands.has(name) ? undefined : this.#offCommands.get(name)
  }

  /** Every plugin's alerts (ADR-0015), in plugin order. */
  get alerts(): AlertDef[] {
    return [...this.#alerts.values()]
  }

  /** Every plugin's Telegram commands, in plugin order. */
  get commands(): PluginCommand[] {
    return [...this.#commands.values()]
  }

  command(name: string): PluginCommand | undefined {
    return this.#commands.get(name)
  }

  get actions(): ActionImpl[] {
    return [...this.#actions.values()]
  }

  action(name: string): ActionImpl | undefined {
    return this.#actions.get(name)
  }

  event(topic: string): EventContract | undefined {
    return this.#events.get(topic)
  }

  get jobs(): JobDef[] {
    return [...this.#jobs.values()]
  }

  /** Each plugin's migrations, applied after core's. */
  migrationSources(): MigrationSource[] {
    return this.plugins.flatMap(({ manifest, migrations }) =>
      migrations === null ? [] : [{ owner: manifest.id, dir: fileURLToPath(migrations) }],
    )
  }
}
