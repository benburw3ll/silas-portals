// Names are public contracts: an action name is an HTTP route and (with "." as "_") a Claude
// tool name, and topics are what widgets subscribe to. Renaming one needs an alias.

/** A plugin id: lowercase words joined by "-", like "weight" or "hue-lights". */
export const PLUGIN_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/

/**
 * "<plugin id>.<name>", where the name is lowerCamelCase or snake_case: "weight.log",
 * "hue.setScene", "legacy.hue_set". At most 64 characters, the limit for Claude tool names.
 */
export const QUALIFIED_NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*\.[a-z][a-zA-Z0-9_]*$/
export const MAX_NAME_LENGTH = 64

/** The plugin id part of a qualified name ("weight" for "weight.log"); the whole name if no dot. */
export function ownerOf(name: string): string {
  const dot = name.indexOf('.')
  return dot === -1 ? name : name.slice(0, dot)
}

export function assertQualifiedName(kind: string, name: string): void {
  if (!QUALIFIED_NAME.test(name) || name.length > MAX_NAME_LENGTH) {
    throw new Error(
      `${kind} name "${name}" must look like "<plugin>.<name>" (for example "weight.log"), at most ${MAX_NAME_LENGTH} characters.`,
    )
  }
}
