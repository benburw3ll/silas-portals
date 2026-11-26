// The one "is this folder inside that one" check for the ops commands (#959). The backup folder,
// the pictures folder, the install's stage, the dev door and the doctor's synced-folder check all
// ask it, so a mistake can't come back in only some of them.
import { isAbsolute, relative, resolve } from 'node:path'

/**
 * Whether `child` is `parent` or a folder in it. A path is outside only when it climbs out (the
 * first part of the relative path is exactly "..") or sits on another drive. A folder whose name
 * merely starts with two dots, such as "..bak", is inside.
 */
export function isInside(child: string, parent: string): boolean {
  const rel = relative(resolve(parent), resolve(child))
  return rel === '' || (rel.split(/[\\/]/)[0] !== '..' && !isAbsolute(rel))
}
