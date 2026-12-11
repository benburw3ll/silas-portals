// The eval home as a pass gets it (#1149), made with the fake AI client: every portal the
// coverage check counts is on, the six everyday portals have their rows, Red Light's rule is on
// its goal's master, each past day's daily lines were built with those portals on, and the
// shared timeline holds what the pattern scenarios ask about (#107).
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { CapsStore } from '../../apps/core/src/ai/caps.ts'
import { AI_KEY_SECRETS } from '../../apps/core/src/ai/client.ts'
import { DEFAULT_HOME_DIR } from '../../apps/core/src/config.ts'
import { openDatabase } from '../../apps/core/src/db/client.ts'
import { createLogger } from '../../apps/core/src/log.ts'
import { MasterStore } from '../../apps/core/src/masters/masters.ts'
import { resolvePaths } from '../../apps/core/src/paths.ts'
import { PLUGINS } from '../../apps/core/src/plugins/plugins.gen.ts'
import { PortalSwitches } from '../../apps/core/src/plugins/switches.ts'
import { fileProvider } from '../../apps/core/src/secrets/key-provider.ts'
import { Scrubber } from '../../apps/core/src/secrets/scrubber.ts'
import { SecretStore } from '../../apps/core/src/secrets/store.ts'
import { correlate } from '../../apps/core/src/stats/correlate.ts'
import { Timeline } from '../../apps/core/src/timeline/timeline.ts'
import {
  DAYS,
  DEALS,
  EVERYDAY_PORTALS,
  LIGHT_RULE,
  PEOPLE,
  TODO_SHOPPING,
  TODO_TASKS,
} from '../../apps/core/test/fixtures/brain-home.ts'
import { dropDevKey, evalCaps, evalPortals, makeEvalHome } from './home.ts'
import { FEW_DAYS, seededStretches, SLEEP_DAYS } from './timeline-seed.ts'

const dirs: string[] = []

afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
})

describe('the eval home', () => {
  it('has every eval portal on, with rows for the six everyday ones', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'silas-evals-'))
    dirs.push(dir)
    const { config, today } = await makeEvalHome(join(dir, 'home'), { capUsd: 1, devKey: null })
    const db = openDatabase(resolvePaths(config.home).db)
    try {
      const on = await new PortalSwitches(db, PLUGINS, config.devPlugins).on()
      expect(on.map((p) => p.manifest.id)).toEqual(evalPortals().map((p) => p.manifest.id))
      expect(on.map((p) => p.manifest.id)).toEqual(expect.arrayContaining([...EVERYDAY_PORTALS]))

      const count = (table: string) =>
        (db.sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n
      const ended = DAYS.length - 1
      expect({
        tasks: count('todo_tasks'),
        shopping: count('todo_shopping'),
        people: count('people_people'),
        notes: count('people_notes'),
        offers: count('deals_offers'),
        checkins: count('physique_checkins'),
        runs: count('red_light_runs'),
      }).toEqual({
        tasks: TODO_TASKS.length,
        shopping: TODO_SHOPPING.length,
        people: PEOPLE.length,
        notes: PEOPLE.reduce((n, p) => n + p.notes.length, 0),
        offers: DEALS.offers.length,
        checkins: 1,
        runs: ended,
      })

      // The run's budget as the home's caps (TE-6): core refuses any call past what is left.
      expect(await new CapsStore(db).get()).toMatchObject({
        totalUsd: 1,
        monthlyUsd: 1,
        dailyUsd: 1,
        callerDailyUsd: 1,
      })

      // The rule: its goal's time, the nudge on, and the one bulb.
      expect((await MasterStore.open(db)).values(LIGHT_RULE.portal)).toMatchObject({
        wants: { [LIGHT_RULE.want]: LIGHT_RULE.time },
        nudges: { [LIGHT_RULE.nudge]: { on: true, lock: { lights: [LIGHT_RULE.light] } } },
      })

      // Built again once every portal was on: yesterday's row has Red Light's and To-do's lines.
      const yesterday = new Date(Date.parse(`${today}T00:00:00.000Z`) - 86_400_000)
        .toISOString()
        .slice(0, 10)
      const row = db.sqlite
        .prepare('SELECT lines FROM daily_summary WHERE day = ?')
        .get(yesterday) as { lines: string } | undefined
      expect(Object.keys(JSON.parse(row?.lines ?? '{}') as object)).toEqual(
        expect.arrayContaining(['red-light']),
      )

      // The timeline's rows for the pattern questions (#107): sleep and weight strongly linked
      // the same day and the next; strain and recovery too few to link.
      const timeline = new Timeline({
        db,
        log: createLogger({ level: 'fatal', stdout: false }),
        plugins: () => [],
      })
      const { sleep, few } = seededStretches(today)
      const read = async (portal: string, metric: string, from: string, to: string) =>
        await timeline.series({ portal, metric, from, to })
      const sleepRows = await read('whoop', 'sleep', sleep.from, sleep.to)
      const weightRows = await read('weight', 'weight', sleep.from, sleep.to)
      expect(sleepRows).toHaveLength(SLEEP_DAYS)
      for (const lag of [0, 1]) {
        expect(correlate(sleepRows, weightRows, lag)).toMatchObject({
          strength: 'strong',
          direction: 'opposite',
          tooLittleData: false,
        })
      }
      const strain = await read('whoop', 'strain', few.from, few.to)
      const recovery = await read('whoop', 'recovery', few.from, few.to)
      expect(correlate(strain, recovery, 0)).toMatchObject({ n: FEW_DAYS, tooLittleData: true })
    } finally {
      db.close()
    }
  })

  it('keeps no dev key in a finished pass home', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'silas-evals-'))
    dirs.push(dir)
    const { config } = await makeEvalHome(join(dir, 'home'), {
      capUsd: 1,
      devKey: 'synthetic-zorbulon-key',
    })
    const paths = resolvePaths(config.home)
    const devKey = async () => {
      const key = await fileProvider(paths.devMasterKey).loadKey()
      if (key === null) throw new Error('the eval home has no file key')
      const db = openDatabase(paths.db)
      try {
        return await (await SecretStore.open(db, key, new Scrubber())).get(AI_KEY_SECRETS.dev)
      } finally {
        db.close()
      }
    }
    expect(await devKey()).toBe('synthetic-zorbulon-key')
    await dropDevKey(config.home)
    expect(await devKey()).toBeNull()
  })

  it('refuses a home in the real data home before it makes any folder', async () => {
    const local = await mkdtemp(join(tmpdir(), 'silas-evals-local-'))
    dirs.push(local)
    vi.stubEnv('LOCALAPPDATA', local)
    try {
      const real = join(local, DEFAULT_HOME_DIR)
      await expect(
        makeEvalHome(join(real, 'evals', 'home-opus-1'), { capUsd: 1, devKey: null }),
      ).rejects.toThrow(/real data home/)
      expect(existsSync(real)).toBe(false)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('caps a pass at what the run has left, the daily caps within their limit', () => {
    expect(evalCaps(120)).toEqual({
      totalUsd: 120,
      monthlyUsd: 120,
      dailyUsd: 50,
      callerDailyUsd: 50,
    })
    expect(evalCaps(0.704)).toMatchObject({ totalUsd: 0.7, dailyUsd: 0.7 })
  })
})
