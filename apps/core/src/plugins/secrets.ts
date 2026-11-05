// A plugin's view of core's secret store (ADR-0004, ADR-0016). It names its secrets without
// its prefix, and core stores them as "<id>.<name>", so a plugin reaches only its own: never
// another plugin's, or core's Claude and Telegram keys. In shadow mode it can read them but not
// change them, so a token that rotates has one owner until the plugin's cutover.
import { ActionError, SECRET_NAME, type PluginMode, type PluginSecrets } from '@widgetbutler/sdk'
import type { SecretStore } from '../secrets/store.ts'

/** Leaves room for the plugin id within the store's 100-character names. */
const MAX_NAME = 32

export function pluginSecrets(store: SecretStore, id: string, mode: PluginMode): PluginSecrets {
  const named = (name: string) => {
    if (name.length > MAX_NAME || !SECRET_NAME.test(name)) {
      throw new Error(
        `"${name}" is not a valid secret name: use lowercase words joined by "." or "-", like "tokens".`,
      )
    }
    return `${id}.${name}`
  }
  const writable = (name: string) => {
    const full = named(name)
    if (mode === 'shadow') {
      throw new ActionError(
        'read_only',
        'Secrets are read-only until this plugin is cut over: v0.1 still owns them.',
        409,
      )
    }
    return full
  }
  return {
    get: async (name) => store.get(named(name)),
    has: async (name) => store.has(named(name)),
    set: async (name, value) => store.set(writable(name), value),
    delete: async (name) => store.delete(writable(name)),
    rotate: async (name, refresh) => store.rotate(writable(name), refresh),
  }
}
