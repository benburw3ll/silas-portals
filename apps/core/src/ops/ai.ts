// `cli ai caps [set ...]` shows and changes the home's AI caps (ai/caps.ts).
// `cli ai import-ledger <file>...`: adds v0.1's AI cost logs to core's ledger, once, so the caps
// keep counting v0.1's spend (ai/legacy-import.ts). Safe while core runs, and to run again.
import { readFile } from 'node:fs/promises'
import { pino } from 'pino'
import { formatUsd } from '../ai/budget.ts'
import { CapsError, CapsStore, type Caps } from '../ai/caps.ts'
import { importLegacyLedger, type LedgerImport } from '../ai/legacy-import.ts'
import type { Config } from '../config.ts'
import { ProfileStore } from '../profile/store.ts'
import { CliError, withDatabase } from './database.ts'

export async function importLedger(
  config: Config,
  files: readonly string[],
): Promise<LedgerImport[]> {
  // Every file is read first, so a wrong path imports nothing.
  const logs = await Promise.all(
    files.map(async (file) => {
      try {
        return { file, text: await readFile(file, 'utf8') }
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code ?? 'unreadable'
        throw new CliError(`Could not read ${file} (${code}), so nothing was imported.`)
      }
    }),
  )
  return await withDatabase(config, async (db) => {
    const profile = await ProfileStore.open(db, pino({ level: 'silent' }))
    return importLegacyLedger(db, logs, profile.timeZone())
  })
}

/** `cli ai caps set` names for the caps' fields. */
const CAP_NAMES: Record<string, keyof Caps> = {
  daily: 'dailyUsd',
  monthly: 'monthlyUsd',
  total: 'totalUsd',
  caller: 'callerDailyUsd',
  warn: 'warnPct',
}

/** `cli ai caps`: the home's AI caps. */
export function showCaps(config: Config): Promise<Caps> {
  return withDatabase(config, (db) => new CapsStore(db).get())
}

/**
 * `cli ai caps set daily=2 monthly=15 total=none caller=0.5 warn=80` (any of them): changes the
 * home's AI caps. A running core uses them for its next call.
 */
export async function setCaps(
  config: Config,
  args: readonly string[],
): Promise<{ before: Caps; after: Caps }> {
  const patch: Record<string, number | null> = {}
  for (const arg of args) {
    const [name = '', value = '', ...extra] = arg.split('=')
    const field = Object.hasOwn(CAP_NAMES, name) ? CAP_NAMES[name] : undefined
    if (field === undefined || extra.length > 0 || value === '') {
      throw new CliError(
        `"${arg}" isn't a cap change: use ${Object.keys(CAP_NAMES).join('|')}=<value>.`,
      )
    }
    if (value === 'none') {
      if (field !== 'totalUsd') throw new CliError('Only the total cap can be "none".')
      patch[field] = null
    } else {
      const n = Number(value.replace(/^\$/, ''))
      if (!Number.isFinite(n)) throw new CliError(`"${arg}": ${value} isn't a number.`)
      patch[field] = n
    }
  }
  return withDatabase(config, async (db) => {
    try {
      return await new CapsStore(db).update(patch)
    } catch (err) {
      if (err instanceof CapsError) throw new CliError(err.message)
      throw err
    }
  })
}

/** The caps as lines for the command line. */
export function formatCaps(caps: Caps): string[] {
  return [
    `daily    ${formatUsd(caps.dailyUsd)}`,
    `monthly  ${formatUsd(caps.monthlyUsd)}`,
    `total    ${caps.totalUsd === null ? 'none' : formatUsd(caps.totalUsd)}`,
    `caller   ${formatUsd(caps.callerDailyUsd)} a day each`,
    `warn     at ${String(caps.warnPct)}% of the daily or monthly cap`,
  ]
}
