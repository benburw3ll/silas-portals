// One eval pass's data home: a new folder the harness makes itself, with the brain fixture's
// synthetic fortnight, every portal but the dev example switched on, the dev key copied in from a
// dev home that already holds it, and AI caps equal to what the run may still spend. Never the
// real data home, never a home the harness didn't just make (it must not exist yet), and nothing
// personal: the fixture is made up and the profile stays the dev default.
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { AI_KEY_SECRETS } from '../../apps/core/src/ai/client.ts'
import { CapsStore } from '../../apps/core/src/ai/caps.ts'
import type { Config } from '../../apps/core/src/config.ts'
import { openDatabase } from '../../apps/core/src/db/client.ts'
import { assertDevHome, devChatEnv } from '../../apps/core/src/ops/dev-door.ts'
import { resolvePaths } from '../../apps/core/src/paths.ts'
import { PLUGINS } from '../../apps/core/src/plugins/plugins.gen.ts'
import { PortalSwitches } from '../../apps/core/src/plugins/switches.ts'
import { fileProvider } from '../../apps/core/src/secrets/key-provider.ts'
import { Scrubber } from '../../apps/core/src/secrets/scrubber.ts'
import { SecretStore } from '../../apps/core/src/secrets/store.ts'
import { loadFixtureHome } from '../../apps/core/test/fixtures/dev-home.ts'

/**
 * Left off in an eval home: the dev example, which no real home has, and the Echo, whose bridge
 * would open UDP 5540 and answer mDNS on the home network (ADR-0034), beside the real app's.
 */
const OFF = new Set(['example', 'echo'])

/** The most one home's daily cap may be (CAP_LIMITS.dailyUsd). */
const MAX_DAILY_CAP = 50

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
  await mkdir(home, { recursive: true })
  const env = { ...process.env, SILAS_HOME: home, SILAS_LOG_LEVEL: 'info' }
  const { config } = devChatEnv(env, join(home, 'unused'), { realAi: opts.devKey !== null })
  const { today } = await loadFixtureHome(config)
  const paths = resolvePaths(config.home)
  const db = openDatabase(paths.db)
  try {
    const switches = new PortalSwitches(db, PLUGINS, config.devPlugins)
    for (const p of PLUGINS) await switches.set(p.manifest.id, !OFF.has(p.manifest.id))
    // The run's budget, as caps on this home only: core reserves every call against them.
    const cap = Math.round(opts.capUsd * 100) / 100
    await new CapsStore(db).update({
      totalUsd: cap,
      monthlyUsd: cap,
      dailyUsd: Math.min(cap, MAX_DAILY_CAP),
      callerDailyUsd: Math.min(cap, MAX_DAILY_CAP),
    })
    if (opts.devKey !== null) {
      const key = await fileProvider(paths.devMasterKey).loadKey()
      if (key === null) throw new EvalHomeError(`${home} has no dev master key.`)
      const secrets = await SecretStore.open(db, key, new Scrubber())
      await secrets.set(AI_KEY_SECRETS.dev, opts.devKey)
    }
  } finally {
    db.close()
  }
  return { config, today }
}
