// `cli memory export <file>` and `cli memory forget --all [--portal <id>]` (#151). The export
// writes every fact with all its fields as JSON into the one file the owner names, never inside
// the data home (ADR-0013), with the same checks as `findings export`. Forget asks first, on the
// terminal or from a pipe, and then deletes every fact, or one portal's. Output names files and
// counts, never a fact's text.
import { mkdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { PLUGIN_ID } from '@silas/sdk'
import { pino } from 'pino'
import type { Config } from '../config.ts'
import { ConsentStore } from '../consent/store.ts'
import type { Db } from '../db/client.ts'
import { MemoryStore } from '../memory/store.ts'
import { resolvePaths } from '../paths.ts'
import { PLUGINS } from '../plugins/plugins.gen.ts'
import { Scrubber } from '../secrets/scrubber.ts'
import { CliError, withDatabase } from './database.ts'
import { realHomes } from './dev-door.ts'
import { NETWORK, writeOver } from './findings.ts'
import { canonical, landsIn } from './inside.ts'

const silent = pino({ level: 'silent' })

// Export and forget check no text, so an empty scrubber does; any compiled-in portal is known.
// The owner's consent (#112) is read from the home first, as core reads it when it starts.
const storeOf = async (db: Db) => {
  const consent = await ConsentStore.open(db)
  return new MemoryStore({
    db,
    log: silent,
    secrets: new Scrubber(),
    portals: () => PLUGINS.map((p) => p.manifest.id),
    policy: (cls, to) => consent.allows(cls, to),
  })
}

/**
 * Writes every fact as JSON to `file` (its folder made if needed), refusing a file that is or
 * lands inside the data home (this one or the real one) and a network or device path. A file of
 * that name is replaced; nothing in the home changes.
 */
export async function exportMemory(
  config: Config,
  file: string,
): Promise<{ file: string; count: number }> {
  const dest = resolve(file)
  const homes = [resolvePaths(config.home).home, ...realHomes(config.localAppData)]
  const refuseInside = () => {
    if (NETWORK.test(dest) || NETWORK.test(canonical(dest))) {
      throw new CliError(`${dest}: name a file on a drive, not a network or device path.`)
    }
    if (landsIn(dest, homes)) {
      throw new CliError(
        `${dest} is inside the data home (or leads there): export to a file outside it.`,
      )
    }
  }
  refuseInside()
  return withDatabase(config, async (db) => {
    const all = await (await storeOf(db)).export()
    // Made first, then checked again with links followed, so a junction made in between is seen.
    await mkdir(dirname(dest), { recursive: true })
    refuseInside()
    await writeOver(dest, `${JSON.stringify(all, null, 2)}\n`)
    return { file: dest, count: all.count }
  })
}

/** `--all`, and `--portal <id>` for one portal's facts only. */
export function parseForgetArgs(args: readonly string[]): { portal: string | null } {
  let all = false
  let portal: string | null = null
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--all') all = true
    else if (arg === '--portal' && args[i + 1] !== undefined && portal === null) {
      portal = args[i + 1] ?? null
      i++
    } else {
      throw new CliError('Use: memory forget --all [--portal <id>]')
    }
  }
  if (!all) throw new CliError('Use: memory forget --all [--portal <id>]')
  if (portal !== null && !PLUGIN_ID.test(portal)) {
    throw new CliError(`"${portal}" is not a portal id (or general).`)
  }
  return { portal }
}

/** The word the owner types to go on. */
export const FORGET_WORD = 'forget'

/**
 * Forgets every fact, or one portal's, once the owner typed FORGET_WORD to `ask`. Answers how
 * many went, or null when the owner didn't confirm (nothing deleted). None to forget asks nothing.
 */
export function forgetMemory(
  config: Config,
  opts: { portal: string | null },
  ask: (prompt: string) => Promise<string>,
): Promise<number | null> {
  return withDatabase(config, async (db) => {
    const store = await storeOf(db)
    const scope = opts.portal === null ? {} : { portal: opts.portal }
    const n = await store.count(opts.portal ?? undefined)
    if (n === 0) return 0
    const which = opts.portal === null ? '' : ` filed under ${opts.portal}`
    const answer = await ask(
      `Forget ${String(n)} memory ${n === 1 ? 'fact' : 'facts'}${which}? This can't be undone ` +
        `here; older backups keep them until they rotate out. Type "${FORGET_WORD}" to go on: `,
    )
    if (answer.trim() !== FORGET_WORD) return null
    return await store.forgetAll(scope)
  })
}
