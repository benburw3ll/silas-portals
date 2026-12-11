// The one "is this folder inside that one" check for the ops commands (#959). The backup folder,
// the pictures folder, the install's stage, the dev door, the exports and the doctor's
// synced-folder check all ask it, so a mistake can't come back in only some of them. `isInside`
// compares names; `within`, `landsIn` and `leadsIntoHome` follow links and junctions too.
import { realpathSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'

/**
 * Whether `child` is `parent` or a folder in it. A path is outside only when it climbs out (the
 * first part of the relative path is exactly "..") or sits on another drive. A folder whose name
 * merely starts with two dots, such as "..bak", is inside.
 */
export function isInside(child: string, parent: string): boolean {
  const rel = relative(resolve(parent), resolve(child))
  return rel === '' || (rel.split(/[\\/]/)[0] !== '..' && !isAbsolute(rel))
}

/** A path as the file system has it, links and junctions followed, for the part that exists. */
export function canonical(path: string): string {
  let head = resolve(path)
  const tail: string[] = []
  for (;;) {
    try {
      return join(realpathSync.native(head), ...tail)
    } catch {
      const up = dirname(head)
      if (up === head) return resolve(path)
      tail.unshift(basename(head))
      head = up
    }
  }
}

/** Whether `path` is `root` or inside it, ignoring case (Windows paths). */
export function within(path: string, root: string): boolean {
  return isInside(canonical(path).toLowerCase(), canonical(root).toLowerCase())
}

/** A folder's identity on disk, or null when it isn't there. */
const idOf = (path: string): string | null => {
  try {
    const st = statSync(path, { bigint: true })
    return `${String(st.dev)}:${String(st.ino)}`
  } catch {
    return null
  }
}

/** Whether `path`, or the nearest part of it that exists, is one of `homes` or inside one. */
export function landsIn(path: string, homes: readonly string[]): boolean {
  if (homes.some((h) => within(path, h))) return true
  // The same folder by another name (a mapped or substituted drive): compare what's on disk.
  const ids = new Set(homes.map(idOf).filter((id) => id !== null))
  for (let at = canonical(path); ; at = dirname(at)) {
    const id = idOf(at)
    if (id !== null && ids.has(id)) return true
    if (dirname(at) === at) return false
  }
}

/**
 * Whether a folder the owner picks for copies (the backup folder, a portal's folder) is lost with
 * the data home: it is `home` or inside it, or holds it, by name or with links and junctions
 * followed; or it lands inside one of `others` (the real data home and its old folder).
 */
export function leadsIntoHome(folder: string, home: string, others: readonly string[]): boolean {
  return (
    isInside(folder, home) ||
    isInside(home, folder) ||
    within(home, folder) ||
    landsIn(folder, [home, ...others])
  )
}
