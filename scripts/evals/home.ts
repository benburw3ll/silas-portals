// One eval pass's data home: a new folder the harness makes itself, with the brain fixture's
// synthetic fortnight, its rows for the six other everyday portals (#1149) and made-up rows on
// the shared timeline for the pattern questions (#107, timeline-seed.ts), every portal but
// the dev example and the Echo switched on, the dev key copied in from a dev home that already holds it, and
// AI caps equal to what the run may still spend. Never the real data home, never a home the
// harness didn't just make (it must not exist yet), and nothing personal: the fixture is made up
// and the profile stays the dev default.
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { PluginDef } from '../../packages/sdk/src/index.ts'
import { AI_KEY_SECRETS } from '../../apps/core/src/ai/client.ts'
import { CapsStore } from '../../apps/core/src/ai/caps.ts'
import type { Config } from '../../apps/core/src/config.ts'
import { openDatabase } from '../../apps/core/src/db/client.ts'
import { migrate } from '../../apps/core/src/db/migrate.ts'
import { CORE_MIGRATIONS } from '../../apps/core/src/db/sources.ts'
import { MasterStore } from '../../apps/core/src/masters/masters.ts'
import { backfillDaily } from '../../apps/core/src/ops/daily.ts'
import { assertDevHome, devChatEnv } from '../../apps/core/src/ops/dev-door.ts'
import { resolvePaths } from '../../apps/core/src/paths.ts'
import { PLUGINS } from '../../apps/core/src/plugins/plugins.gen.ts'
import { PluginRegistry } from '../../apps/core/src/plugins/registry.ts'
import { PortalSwitches } from '../../apps/core/src/plugins/switches.ts'
import { fileProvider } from '../../apps/core/src/secrets/key-provider.ts'
import { Scrubber } from '../../apps/core/src/secrets/scrubber.ts'
import { SecretStore } from '../../apps/core/src/secrets/store.ts'
import {
  DAYS,
  LIGHT_RULE,
  lightRulePatch,
  seedEverydayPortals,
} from '../../apps/core/test/fixtures/brain-home.ts'
import { loadFixtureHome } from '../../apps/core/test/fixtures/dev-home.ts'
import { seedTimeline } from './timeline-seed.ts'

/**
 * Left off in an eval home: the dev example, which no real home has, and the Echo, whose bridge
 * would open UDP 5540 and answer mDNS on the home network (ADR-0034), beside the real app's.
 */
const OFF = new Set(['example', 'echo'])

/** The portals an eval home runs: every one but those left off. The coverage check reads it. */
export const evalPortals = (plugins: readonly PluginDef[] = PLUGINS): PluginDef[] =>
  plugins.filter((p) => !OFF.has(p.manifest.id))

/** The most one home's daily cap may be (CAP_LIMITS.dailyUsd). */
const MAX_DAILY_CAP = 50

/**
 * A pass's caps for what the whole run may still spend: the total and the month at it, so no
 * midnight or month end gives the pass more, and the daily ones too, within CAP_LIMITS.
 */
export function evalCaps(capUsd: number) {
  const cap = Math.round(capUsd * 100) / 100
  return {
    totalUsd: cap,
    monthlyUsd: cap,
    dailyUsd: Math.min(cap, MAX_DAILY_CAP),
    callerDailyUsd: Math.min(cap, MAX_DAILY_CAP),
  }
}

export class EvalHomeError extends Error {
  override name = 'EvalHomeError'
}

/** The dev key, read from a dev home that holds it (a file key, never the real home's keyring). */
export async function readDevKey(keyHome: string): Promise<string> {
  assertDevHome(keyHome, process.env.LOCALAPPDATA ?? null)
  const paths = resolvePaths(keyHome)
  if (!existsSync(paths.db) || !existsSync(paths.devMasterKey)) {
    throw new EvalHomeError(
      `${keyHome} isn't a dev home with a key. Copy the dev key into one first (docs/testing/evals.md).`,
    )
  }
  const key = await fileProvider(paths.devMasterKey).loadKey()
  if (key === null) throw new EvalHomeError(`${keyHome} has no dev master key.`)
  const db = openDatabase(paths.db)
  try {
    const value = await (await SecretStore.open(db, key, new Scrubber())).get(AI_KEY_SECRETS.dev)
    if (value === null) {
      throw new EvalHomeError(
        `${keyHome} holds no ${AI_KEY_SECRETS.dev}. Copy it in first (docs/testing/evals.md).`,
      )
    }
    return value
  } finally {
    db.close()
  }
}

/**
 * Takes the dev key out of a finished pass's home. The home stays for reading (its log, its
 * data), but a copy of the key beside the file key that opens it would outlive the run in every
 * pass's folder. Core has stopped by then; a home with no key or no secrets is left as it is.
 */
export async function dropDevKey(home: string): Promise<void> {
  assertDevHome(home, process.env.LOCALAPPDATA ?? null)
  const paths = resolvePaths(home)
  if (!existsSync(paths.db) || !existsSync(paths.devMasterKey)) return
  const key = await fileProvider(paths.devMasterKey).loadKey()
  if (key === null) return
  const db = openDatabase(paths.db)
  try {
    await (await SecretStore.open(db, key, new Scrubber())).delete(AI_KEY_SECRETS.dev)
  } finally {
    db.close()
  }
}

export interface EvalHome {
  config: Config
  /** The home's today, which the fixture's today became. */
  today: string
}

/**
 * Makes a pass's home at `home` (which must not exist yet). `capUsd` is what the whole run may
 * still spend: the home's caps are set to it, so core itself refuses any call past it. With no
 * `devKey` the home runs the fake AI client and spends nothing.
 */
export async function makeEvalHome(
  home: string,
  opts: { capUsd: number; devKey: string | null },
): Promise<EvalHome> {
  if (existsSync(home)) throw new EvalHomeError(`${home} already exists: an eval home is new.`)
  if (!(opts.capUsd > 0)) throw new EvalHomeError('No budget left for another pass.')
  // Before the folder is made: not even an empty one lands in the real data home.
  assertDevHome(home, process.env.LOCALAPPDATA ?? null)
  await mkdir(home, { recursive: true })
  const env = { ...process.env, SILAS_HOME: home, SILAS_LOG_LEVEL: 'info' }
  const { config } = devChatEnv(env, join(home, 'unused'), { realAi: opts.devKey !== null })
  const { today, clock } = await loadFixtureHome(config)
  const paths = resolvePaths(config.home)
  const db = openDatabase(paths.db)
  try {
    const switches = new PortalSwitches(db, PLUGINS, config.devPlugins)
    const on = new Set(evalPortals().map((p) => p.manifest.id))
    for (const p of PLUGINS) await switches.set(p.manifest.id, on.has(p.manifest.id))
    // The everyday portals' rows (#1149) need their tables, which core would make at its start.
    const running = await switches.on()
    await migrate(db.sqlite, [CORE_MIGRATIONS, ...new PluginRegistry(running).migrationSources()])
    await seedEverydayPortals(db.plugins, today, clock)
    // Rows on the shared timeline before the fortnight, for the pattern questions (#107).
    await seedTimeline(db, today)
    // Red Light's one rule is its goal's master: the write the owner's Set rule click makes.
    const ruled = running.find((p) => p.manifest.id === LIGHT_RULE.portal)
    if (ruled === undefined) throw new EvalHomeError(`${LIGHT_RULE.portal} is off: no light rule.`)
    await (await MasterStore.open(db)).update(ruled, lightRulePatch())
    // The run's budget, as caps on this home only: core reserves every call against them.
    await new CapsStore(db).update(evalCaps(opts.capUsd))
    if (opts.devKey !== null) {
      const key = await fileProvider(paths.devMasterKey).loadKey()
      if (key === null) throw new EvalHomeError(`${home} has no dev master key.`)
      const secrets = await SecretStore.open(db, key, new Scrubber())
      await secrets.set(AI_KEY_SECRETS.dev, opts.devKey)
    }
  } finally {
    db.close()
  }
  // Again, now that every portal is on and has its rows: each past day's lines are replaced.
  await backfillDaily(config, DAYS.length - 1)
  return { config, today }
}
