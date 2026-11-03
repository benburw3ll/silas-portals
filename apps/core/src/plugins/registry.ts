// Checks the compiled-in plugins once, at startup, and indexes their actions, events and jobs.
// Anything inconsistent (a duplicate name, a name outside the plugin's prefix, an input that
// isn't an object) stops core from starting, so it shows up in dev and CI, not at call time.
import { fileURLToPath } from 'node:url'
import {
  ownerOf,
  PLUGIN_ID,
  SDK_API_VERSION,
  type ActionImpl,
  type EventContract,
  type JobDef,
  type PluginDef,
} from '@widgetbutler/sdk'
import { z } from 'zod'
import type { MigrationSource } from '../db/migrate.ts'
import { actionSchemas } from './tools.ts'

/**
 * Ids for core's own names ("core.backup"), the v0.1 bridge ("legacy.<tool>") and the assistant
 * and Telegram, which are part of core (ADR-0011).
 */
export const RESERVED_IDS: ReadonlySet<string> = new Set([
  'core',
  'legacy',
  'assistant',
  'telegram',
])

export class PluginError extends Error {
  override name = 'PluginError'
}

export class PluginRegistry {
  readonly plugins: readonly PluginDef[]
  readonly #actions = new Map<string, ActionImpl>()
  readonly #events = new Map<string, EventContract>()
  readonly #jobs = new Map<string, JobDef>()

  constructor(plugins: readonly PluginDef[]) {
    this.plugins = plugins
    const ids = new Set<string>()
    for (const { manifest, actions, events, jobs } of plugins) {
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
        this.#events.set(event.topic, event)
      }
      for (const job of jobs) {
        own('job', job.name, this.#jobs)
        this.#jobs.set(job.name, job)
      }
    }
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
