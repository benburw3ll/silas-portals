// A plugin's own secrets (ADR-0004, ADR-0016): API tokens, client keys and the like, encrypted
// in core's store. A plugin names them without its prefix ("tokens"), and core stores them as
// "<id>.<name>" ("whoop.tokens"), so no plugin can reach another's or core's. Values never
// leave core except to the plugin's own code, and never belong in logs or action results.

/** A secret's name within its plugin: lowercase words joined by "." or "-", like "tokens". */
export const SECRET_NAME = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/

export interface PluginSecrets {
  get(name: string): Promise<string | null>
  has(name: string): Promise<boolean>
  /** Refused (409 "read_only") in shadow mode: v0.1 still owns the plugin's secrets then. */
  set(name: string, value: string): Promise<void>
  /** True if there was one. Refused in shadow mode. */
  delete(name: string): Promise<boolean>
  /**
   * Reads, refreshes and writes one secret with no other rotation of it in between, for tokens
   * that change on every refresh. `refresh` gets the current value (null if none) and returns
   * the new one, which is saved the moment it returns, so a rotated token is never lost.
   * Refused in shadow mode, so a rotating token has one owner until the cutover.
   */
  rotate(name: string, refresh: (current: string | null) => Promise<string>): Promise<string>
}
