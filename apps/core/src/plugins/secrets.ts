// A plugin's view of core's secret store (ADR-0004, ADR-0016). It names its secrets without
// its prefix, and core stores them as "<id>.<name>", so a plugin reaches only its own: never
// another plugin's, or core's Claude and Telegram keys.
import { SECRET_NAME, type PluginSecrets } from '@silas/sdk'
import type { SecretStore } from '../secrets/store.ts'

/** Leaves room for the plugin id within the store's 100-character names. */
const MAX_NAME = 32

export function pluginSecrets(store: SecretStore, id: string): PluginSecrets {
  const named = (name: string) => {
    if (name.length > MAX_NAME || !SECRET_NAME.test(name)) {
      throw new Error(
        `"${name}" is not a valid secret name: use lowercase words joined by "." or "-", like "tokens".`,
      )
    }
    return `${id}.${name}`
  }
  return {
    get: async (name) => store.get(named(name)),
    has: async (name) => store.has(named(name)),
    // The scrubber keys a replace by the full name: one portal's never reaches another's or core's.
    set: async (name, value, options) =>
      store.set(named(name), value, { replace: options?.replace === true }),
    delete: async (name) => store.delete(named(name)),
    rotate: async (name, refresh, options) =>
      store.rotate(named(name), refresh, { replace: options?.replace === true }),
  }
}
