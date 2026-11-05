// ctx.secrets: a plugin reads its own secrets, "<plugin id>.<name>", and nothing else. Values come
// from the encrypted store, which registers each one (and each string inside a JSON one) with the
// log scrubber as it is read. Plugins can't write secrets: they come from `cli secrets`.
import type { PluginSecrets } from '@widgetbutler/sdk'
import type { SecretStore } from './store.ts'

/** A secret's short name: what follows "<plugin id>.". */
const NAME = /^[a-z][a-z0-9-]{0,63}$/

export function pluginSecrets(store: SecretStore, pluginId: string): PluginSecrets {
  return {
    get: async (name) => {
      if (!NAME.test(name)) {
        throw new Error(`"${name}" isn't a secret name: lowercase letters, digits and "-".`)
      }
      return await store.get(`${pluginId}.${name}`)
    },
  }
}
