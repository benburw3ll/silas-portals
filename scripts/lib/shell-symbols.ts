// The release shell's symbols (#1425): `pnpm desktop build` keeps SilasPortals.exe's .pdb beside
// the Rust target folder, never in the stage, so a dump of a hung or crashed installed shell can
// be read (docs/install.md, "A shell that doesn't answer"). Each link has its own .pdb, which no
// other exe matches, so the folder is named after the exe's hash and the installed exe finds it.
import { createHash } from 'node:crypto'
import { copyFile, mkdir, readdir, readFile, rm, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'

/** The name the linker wrote into the exe: a debugger looks for this file. */
const PDB = 'silas_portals.pdb'
/** How many builds' symbols are kept, the newest. */
const KEEP = 20

/** The folder name for an exe's symbols: the start of its SHA-256. */
export const symbolsId = (exe: Buffer): string =>
  createHash('sha256').update(exe).digest('hex').slice(0, 16)

/**
 * Copies the .pdb beside `exe` to `<symbols>\<exe's hash>`, drops the oldest, and says where. The
 * installed exe's stay however old they are: installs that change only core keep that exe for long.
 */
export async function keepSymbols(
  release: string,
  exe: string,
  symbols: string,
  installed?: string,
  keep = KEEP,
): Promise<string> {
  const dir = join(symbols, symbolsId(await readFile(join(release, exe))))
  // Made anew, so it counts as the newest.
  await rm(dir, { recursive: true, force: true })
  await mkdir(dir, { recursive: true })
  await copyFile(join(release, PDB), join(dir, PDB))
  const kept = await Promise.all(
    (await readdir(symbols)).map(async (name) => {
      const path = join(symbols, name)
      return { path, at: (await stat(path)).mtimeMs }
    }),
  )
  kept.sort((a, b) => b.at - a.at)
  const inUse =
    installed === undefined ? null : await readFile(installed).then(symbolsId, () => null)
  for (const old of kept.slice(keep)) {
    if (basename(old.path) !== inUse) await rm(old.path, { recursive: true, force: true })
  }
  return dir
}
