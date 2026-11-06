// The shell stamp (#198): which shell a staged build holds. `pnpm desktop build` writes it beside
// SilasPortals.exe as shell.json, and `cli install` compares the staged one with the installed
// one to tell a change that is only in core\ (apps/core/src/ops/install.ts). The exe's own bytes
// can't tell: the linker writes the time into every link. So the id is a hash of what the exe is
// built from: every file under apps/desktop/src-tauri that git doesn't ignore (the sources,
// Cargo.lock, tauri.conf.json, the icons and the pinned toolchain), the UI it embeds (its
// frontendDist, apps/ui/dist) and the Rust compiler's version. When git can't be read, the stamp
// is one no other build has, so the install is a full one.
import { createHash, randomUUID } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Git } from './build-stamp.ts'

/** The stamp's file name, beside SilasPortals.exe. */
export const SHELL_FILE = 'shell.json'

export interface ShellStamp {
  id: string
  /** The shell knows `--restart-core`, so a core-only change can be installed while it runs. */
  restartCore: true
}

/** Every file under a folder, as forward-slash paths relative to it, sorted. */
function filesUnder(dir: string, rel = ''): string[] {
  return readdirSync(join(dir, rel), { withFileTypes: true })
    .flatMap((e) => {
      const path = rel === '' ? e.name : `${rel}/${e.name}`
      return e.isDirectory() ? filesUnder(dir, path) : [path]
    })
    .sort()
}

/**
 * The stamp for the shell built from this checkout now. `tauriDir` and `uiDist` are given relative
 * to `repo` with forward slashes; `rustc` is what `rustc -V` printed in `tauriDir`.
 */
export function shellStamp(o: {
  repo: string
  tauriDir: string
  uiDist: string
  git: Git
  rustc: string
}): ShellStamp {
  const hash = createHash('sha256')
  const add = (name: string, content: Buffer | string): void => {
    hash.update(`${name}\0${String(content.length)}\0`)
    hash.update(content)
  }
  let sources: string[]
  try {
    const listed = o.git([
      'ls-files',
      '-z',
      '--cached',
      '--others',
      '--exclude-standard',
      '--',
      o.tauriDir,
    ])
    sources = [...new Set(listed.split('\0').filter((p) => p !== ''))].sort()
  } catch {
    return { id: `unknown-${randomUUID()}`, restartCore: true }
  }
  for (const file of sources) {
    let content: Buffer | string
    try {
      content = readFileSync(join(o.repo, file))
    } catch {
      // In git's index, but deleted from the tree.
      content = '(missing)'
    }
    add(file, content)
  }
  for (const file of filesUnder(join(o.repo, o.uiDist))) {
    add(`${o.uiDist}/${file}`, readFileSync(join(o.repo, o.uiDist, file)))
  }
  add('rustc', o.rustc.trim())
  return { id: hash.digest('hex').slice(0, 16), restartCore: true }
}
