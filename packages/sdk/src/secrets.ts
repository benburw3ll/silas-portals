// A plugin's own secrets (ADR-0004, ADR-0016): API tokens, client keys and the like, encrypted
// in core's store. A plugin names them without its prefix ("tokens"), and core stores them as
// "<id>.<name>" ("whoop.tokens"), so no plugin can reach another's or core's. Values never
// leave core except to the plugin's own code, and never belong in logs or action results.

/** A secret's name within its plugin: lowercase words joined by "." or "-", like "tokens". */
export const SECRET_NAME = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/

/** How `set` and `rotate` treat the secret's earlier values. */
export interface SecretSetOptions {
  /**
   * Once the new value is saved, core's log scrubber forgets this secret's earlier values and
   * masks only the new one, so the scrubber doesn't grow with every write. Right only for a
   * value that is dead the moment the new one exists: state a portal rewrites often (a bridge's
   * commissioning state), or a session whose every answer replaces it. Never for a token an
   * earlier value of which may still work: without it, every earlier value stays masked.
   */
  replace?: boolean
}

export interface PluginSecrets {
  get(name: string): Promise<string | null>
  has(name: string): Promise<boolean>
  set(name: string, value: string, options?: SecretSetOptions): Promise<void>
  /** True if there was one. */
  delete(name: string): Promise<boolean>
  /**
   * Reads, refreshes and writes one secret with no other rotation of it in between, for tokens
   * that change on every refresh. `refresh` gets the current value (null if none) and returns
   * the new one, which is saved the moment it returns, so a rotated token is never lost; a
   * `refresh` that throws saves nothing. `options` are `set`'s: by default every earlier value
   * stays masked in the log.
   */
  rotate(
    name: string,
    refresh: (current: string | null) => Promise<string>,
    options?: SecretSetOptions,
  ): Promise<string>
}
