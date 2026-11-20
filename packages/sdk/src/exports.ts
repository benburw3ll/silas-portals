// One-way exports (ADR-0012): readable copies of a plugin's data in the owner's export folders,
// under "<folder>\<plugin name>\", and straight into the portal's own folder when the owner set
// one (ADR-0041). Core writes them atomically, keeps a .bak of the previous copy, and skips
// unchanged files.

/** An ExportResult's `folder` for the portal's own folder (ADR-0041). */
export const OWN_FOLDER = -1

/**
 * What happened in one export folder, by its place in the owner's list (0 is the first), or in
 * the portal's own folder (OWN_FOLDER).
 */
export interface ExportResult {
  folder: number
  status: 'written' | 'unchanged' | 'failed'
  /** For a failure: a short code such as "missing" or "EACCES", never a path. */
  error?: string
}

export interface PluginExports {
  /**
   * Writes `path` (relative, "/"-separated, such as "Weight/weight-log.csv" without the plugin
   * folder) in every export folder. Resolves with one result per folder; a failing folder
   * doesn't stop the others. Throws for a path that isn't relative.
   */
  write(path: string, data: string | Uint8Array): Promise<ExportResult[]>
  /**
   * Deletes `path` (and its .bak) wherever `write` puts it: every export folder and the portal's
   * own folder. A file that isn't there is fine; one that can't be deleted is logged, not thrown.
   * Throws only for a path that isn't relative.
   */
  remove(path: string): Promise<void>
  /** The file's bytes from the first export folder, or null when it isn't there (or none is set). */
  read(path: string): Promise<Uint8Array | null>
}

/** Names Windows keeps for devices, whatever the case or extension, as core's exports.ts has it. */
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i

/**
 * Checks an export path and returns its segments: relative, "/" or "\" separated, no "." or
 * ".." and nothing Windows forbids in a file name. Throws an Error that says what's wrong.
 */
export function exportPathSegments(path: string): string[] {
  const segments = path.split(/[\\/]/)
  const bad = (why: string) => new Error(`Export path "${path}" ${why}.`)
  if (path === '' || segments.some((s) => s === '')) throw bad('has an empty part')
  if (/^[A-Za-z]:/.test(path) || path.startsWith('/') || path.startsWith('\\'))
    throw bad('must be relative')
  for (const s of segments) {
    if (s === '.' || s === '..') throw bad('may not contain "." or ".."')
    // eslint-disable-next-line no-control-regex
    if (/[<>:"|?*\u0000-\u001f]/.test(s) || /[. ]$/.test(s) || RESERVED.test(s)) {
      throw bad('has a name Windows refuses')
    }
  }
  return segments
}
