// Loads the proof of the brain's fixture home (#207, brain-home.ts beside this file) into a dev
// home, so its question can be asked there by hand: with the fake AI, or once with the dev key
// (`pnpm dev:chat --real-ai`). The fixture's days move so its today is the home's today.
// scripts/dev-fixture.ts (`pnpm dev:fixture`) runs it.
//
// It writes only into a dev home: never the real data home or anything inside it, only a home
// whose key is a file (a dev core's), and only a new home or one a dev core made
// (`dev-master.key` beside the database). It never mixes the fixture into data that is there:
// a home with rows in the fixture's tables is refused. No AI, no Telegram and no secrets.
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { pino } from 'pino'
import { history, state } from '../../../../plugins/meal/server/schema.ts'
import { habits } from '../../../../plugins/quit-that/server/schema.ts'
import { entries as weighIns } from '../../../../plugins/weight/server/schema.ts'
import { DAYS, type SeedClock, seedBrainHome, TOUCHED } from './brain-home.ts'
import type { Config } from '../../src/config.ts'
import { openDatabase, type Db } from '../../src/db/client.ts'
import { migrate } from '../../src/db/migrate.ts'
import { CORE_MIGRATIONS } from '../../src/db/sources.ts'
import { backfillDaily } from '../../src/ops/daily.ts'
import { CliError } from '../../src/ops/database.ts'
import { assertDevHome } from '../../src/ops/dev-door.ts'
import { resolvePaths } from '../../src/paths.ts'
import { PLUGINS } from '../../src/plugins/plugins.gen.ts'
import { PluginRegistry } from '../../src/plugins/registry.ts'
import { PortalSwitches } from '../../src/plugins/switches.ts'
import { ProfileStore } from '../../src/profile/store.ts'
import { fileProvider } from '../../src/secrets/key-provider.ts'
import { dayKey } from '../../src/time.ts'

/** The portals the fixture writes: the three its question touches. */
const PORTALS = TOUCHED.map((p) => p.id)

/** Whether any of the fixture's tables already holds a row. */
async function taken(db: Db): Promise<boolean> {
  const p = db.plugins
  const rows = await Promise.all([
    p.select({ id: state.id }).from(state).limit(1),
    p.select({ date: history.date }).from(history).limit(1),
    p.select({ id: habits.id }).from(habits).limit(1),
    p.select({ day: weighIns.day }).from(weighIns).limit(1),
  ])
  return rows.some((r) => r.length > 0)
}

export interface FixtureLoaded {
  /** The home's today, which the fixture's today became. */
  today: string
  /** When it was written, in the hub's time zone: nothing of today's is later (#1400). */
  clock: SeedClock
  /** The past days the daily summary was built for. */
  built: string[]
}

/** Loads the fixture into `config.home`, a dev home; see the top of this file for the rules. */
export async function loadFixtureHome(
  config: Config,
  now: Date = new Date(),
): Promise<FixtureLoaded> {
  assertDevHome(config.home, config.localAppData)
  if (config.keyProvider !== 'file') {
    throw new CliError(
      'The fixture goes only into a dev home, whose key is a file (SILAS_KEY_PROVIDER=file).',
    )
  }
  const paths = resolvePaths(config.home)
  if (existsSync(paths.db) && !existsSync(paths.devMasterKey)) {
    throw new CliError(
      `${config.home} has a database no dev core made (no dev-master.key), so the fixture stays out of it. ` +
        'Set SILAS_HOME to a new folder.',
    )
  }
  await mkdir(config.home, { recursive: true })
  // Marks the home as a dev one, as a dev core's first start would.
  await fileProvider(paths.devMasterKey).loadOrCreateKey()
  const db = openDatabase(paths.db)
  let today: string
  let clock: SeedClock
  try {
    await migrate(db.sqlite, [CORE_MIGRATIONS])
    const on = await new PortalSwitches(db, PLUGINS, config.devPlugins).on()
    const off = PORTALS.filter((id) => !on.some((p) => p.manifest.id === id))
    if (off.length > 0) {
      throw new CliError(
        `Switch on ${off.join(', ')} in that home first: pnpm dev:chat plugins enable ${off.join(' ')}`,
      )
    }
    // As core's start does: every portal switched on gets its tables.
    await migrate(db.sqlite, [CORE_MIGRATIONS, ...new PluginRegistry(on).migrationSources()])
    if (await taken(db)) {
      throw new CliError(
        `${config.home} already has data in Meal, Quit That or Weight, and the fixture ` +
          'never mixes with it. Set SILAS_HOME to a new folder.',
      )
    }
    const profile = await ProfileStore.open(db, pino({ level: 'silent' }))
    clock = { now, timeZone: profile.timeZone() }
    today = dayKey(now, clock.timeZone)
    await seedBrainHome(db.plugins, today, clock)
  } finally {
    db.close()
  }
  const built = await backfillDaily(config, DAYS.length - 1)
  return { today, clock, built }
}
