// The shared timeline (#105, ADR-0086): ctx.timeline through the host, refused without a catalog
// entry and reaching only the portal's own rows; a day rewritten whole and a backfill run twice
// that leaves the same rows; the 400-day prune in `core.auditTrim`; and the backfill core runs
// once per portal at start, for a portal switched on later, and again from the CLI. Invented
// portals and synthetic numbers only.
import { join } from 'node:path'
import {
  defineManifest,
  defineMaster,
  definePlugin,
  inTimelineRange,
  SDK_API_VERSION,
  type DataEntry,
  type DataUnit,
  type PluginContext,
  type PluginDef,
} from '@silas/sdk'
import { and, eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { startCore, type RunningCore } from '../src/core.ts'
import { openDatabase, type Db } from '../src/db/client.ts'
import { settings, timelineEvents, timelineMetrics } from '../src/db/schema/core.ts'
import { coreJobs } from '../src/jobs/core-jobs.ts'
import { CliError } from '../src/ops/database.ts'
import { backfillTimeline, parseTimelineBackfillArgs } from '../src/ops/timeline.ts'
import { DB_FILE } from '../src/paths.ts'
import { PortalSwitches } from '../src/plugins/switches.ts'
import { backfilledRow } from '../src/timeline/backfill.ts'
import { silentLogger, tempHome, testApp, testConfig, type TestApp } from './helpers.ts'

const entry = (name: string, kind: 'metric' | 'event', unit: DataUnit): DataEntry => ({
  name,
  kind,
  about: 'Synthetic numbers for the test',
  unit,
  granularity: kind === 'metric' ? 'day' : 'moment',
  class: 'general',
  readBy: [],
})

/** The synthetic hums a portal's own table would keep, by owner day. */
const KEPT = new Map([
  ['2030-01-01', [{ at: '2030-01-01T08:00:00.000Z', ms: 1200, dial: 'dial-1' }]],
  [
    '2030-01-02',
    [
      { at: '2030-01-02T09:30:00.000Z', ms: 800, dial: 'dial-2' },
      { at: '2030-01-02T21:00:00.000Z', ms: 400, dial: 'dial-1' },
    ],
  ],
])

/** One day of the hums, rewritten whole, as a portal's writer would. */
const writeDay = (ctx: PluginContext, day: string) =>
  ctx.timeline.rewriteDay(day, (w) => {
    const hums = KEPT.get(day) ?? []
    w.metric('hums', hums.length)
    for (const h of hums) w.event('hummed', { at: h.at, subject: h.dial, value: h.ms })
  })

/** An invented portal with a hums metric and a hummed event; `ran` records each backfill. */
const portal = (id: string, ran: string[] = [], more: { offByDefault?: boolean } = {}): PluginDef =>
  definePlugin({
    manifest: defineManifest({
      id,
      name: `Example ${id}`,
      version: '0.1.0',
      description: 'An invented portal.',
      apiVersion: SDK_API_VERSION,
      ...more,
      master: defineMaster({
        knows: {
          data: [entry(`${id}.hums`, 'metric', 'count'), entry(`${id}.hummed`, 'event', 'ms')],
        },
      }),
    }),
    timeline: {
      backfill: async (ctx, range) => {
        ran.push(id)
        for (const day of KEPT.keys()) if (inTimelineRange(day, range)) await writeDay(ctx, day)
      },
    },
  })

/** Every row the timeline holds, without what a rewrite changes (the event ids, updated_at). */
async function rows(db: Db) {
  const m = timelineMetrics
  const e = timelineEvents
  const metrics = await db.orm
    .select({
      portal: m.portal,
      metric: m.metric,
      subject: m.subject,
      day: m.day,
      value: m.value,
      unit: m.unit,
    })
    .from(m)
    .orderBy(m.portal, m.day, m.metric)
  const events = await db.orm
    .select({
      portal: e.portal,
      kind: e.kind,
      subject: e.subject,
      at: e.at,
      day: e.day,
      value: e.value,
      unit: e.unit,
    })
    .from(e)
    .orderBy(e.at)
  return { metrics, events }
}

const ctxOf = (t: TestApp, id: string): PluginContext =>
  t.host.context(id, new AbortController().signal)

describe('ctx.timeline (#105, ADR-0086)', () => {
  it('refuses a write with no catalog entry, and a portal reads only its own rows', async () => {
    const t = await testApp({ plugins: [portal('zorba'), portal('zorbo')] })
    const a = ctxOf(t, 'zorba')
    await expect(a.timeline.metric('buzzes', '2030-01-01', 1)).rejects.toThrow(
      /"zorba\.buzzes" has no data catalog entry of kind 'metric'/,
    )
    await expect(a.timeline.event('hums')).rejects.toThrow(/kind 'event'/)
    expect(await rows(t.db)).toEqual({ metrics: [], events: [] })

    await writeDay(a, '2030-01-01')
    await ctxOf(t, 'zorbo').timeline.metric('hums', '2030-01-01', 7)
    const own = await a.timeline.read({ metric: 'hums', from: '2030-01-01', to: '2030-12-31' })
    expect(own).toEqual([
      { metric: 'hums', subject: '', day: '2030-01-01', value: 1, unit: 'count' },
    ])
    // Core's own reads cross portals, and list every declared kind with what is held of it.
    expect(
      await t.timeline.series({
        portal: 'zorbo',
        metric: 'hums',
        from: '2030-01-01',
        to: '2030-01-31',
      }),
    ).toEqual([{ day: '2030-01-01', value: 7 }])
    const kinds = await t.timeline.kinds()
    expect(kinds.map((k) => [k.entry, k.type, k.unit, k.rows, k.first])).toEqual([
      ['zorba.hums', 'metric', 'count', 1, '2030-01-01'],
      ['zorba.hummed', 'event', 'ms', 1, '2030-01-01'],
      ['zorbo.hums', 'metric', 'count', 1, '2030-01-01'],
      ['zorbo.hummed', 'event', 'ms', 0, null],
    ])
  })

  it('rewrites a day whole, and a backfill run twice leaves the same rows', async () => {
    const zorba = portal('zorba')
    const t = await testApp({ plugins: [zorba] })
    const ctx = ctxOf(t, 'zorba')
    await zorba.timeline?.backfill(ctx, {})
    const first = await rows(t.db)
    expect(first.metrics.map((m) => [m.day, m.value])).toEqual([
      ['2030-01-01', 1],
      ['2030-01-02', 2],
    ])
    expect(first.events.map((e) => [e.day, e.subject, e.value, e.unit])).toEqual([
      ['2030-01-01', 'dial-1', 1200, 'ms'],
      ['2030-01-02', 'dial-2', 800, 'ms'],
      ['2030-01-02', 'dial-1', 400, 'ms'],
    ])
    await zorba.timeline?.backfill(ctx, {})
    expect(await rows(t.db)).toEqual(first)

    // A day rewritten with less keeps nothing of what it held, and the other day is untouched.
    await ctx.timeline.rewriteDay('2030-01-02', (w) => {
      w.metric('hums', 0)
    })
    const after = await rows(t.db)
    expect(after.metrics.map((m) => [m.day, m.value])).toEqual([
      ['2030-01-01', 1],
      ['2030-01-02', 0],
    ])
    expect(after.events.map((e) => e.day)).toEqual(['2030-01-01'])
  })

  it('core.auditTrim drops events more than 400 days old and keeps every metric', async () => {
    const clock = new Date('2031-02-06T09:00:00Z')
    const t = await testApp({ plugins: [portal('zorba')], now: () => clock })
    const ctx = ctxOf(t, 'zorba')
    // 2031-02-06 09:00 less 400 days is 2030-01-02 09:00.
    for (const at of ['2030-01-01T09:00:00Z', '2030-01-02T10:00:00Z', '2031-02-05T09:00:00Z']) {
      await ctx.timeline.event('hummed', { at })
      await ctx.timeline.metric('hums', at.slice(0, 10), 1)
    }
    const job = coreJobs({
      db: t.db,
      paths: { blobs: '/nowhere', backups: '/nowhere' },
      key: Buffer.alloc(32),
      log: silentLogger(),
      daily: t.daily,
      timeline: t.timeline,
    }).find((j) => j.name === 'core.auditTrim')
    await job?.run(new AbortController().signal, clock)
    const left = await rows(t.db)
    expect(left.events.map((e) => e.day)).toEqual(['2030-01-02', '2031-02-05'])
    expect(left.metrics.map((m) => m.day)).toEqual(['2030-01-01', '2030-01-02', '2031-02-05'])
  })
})

describe('the timeline backfill (#105, ADR-0086)', () => {
  it('runs once per portal at start, records it, runs for a portal switched on later, and the CLI runs it again', async () => {
    const home = await tempHome()
    const config = testConfig(home.home)
    const ran: string[] = []
    const plugins = [portal('zorba', ran), portal('zorbo', ran, { offByDefault: true })]
    const recorded = async (core: RunningCore, id: string) => {
      const row = backfilledRow(id)
      const found = await core.db.orm
        .select({ key: settings.key })
        .from(settings)
        .where(and(eq(settings.owner, row.owner), eq(settings.key, row.key)))
      return found.length === 1
    }
    let core: RunningCore | undefined
    try {
      core = await startCore(config, { stdout: false, plugins })
      expect(await core.backfilled).toEqual(['zorba'])
      expect([await recorded(core, 'zorba'), await recorded(core, 'zorbo')]).toEqual([true, false])
      expect((await rows(core.db)).metrics).toHaveLength(2)
      await core.stop('test restart')
      core = undefined

      // Started again: nothing runs twice.
      core = await startCore(config, { stdout: false, plugins })
      expect(await core.backfilled).toEqual([])
      await core.stop('test restart')
      core = undefined

      // The owner switches zorbo on; the start that brings runs its backfill, and only its.
      const file = openDatabase(join(home.home, DB_FILE))
      try {
        await new PortalSwitches(file, plugins, false).set('zorbo', true)
      } finally {
        file.close()
      }
      core = await startCore(config, { stdout: false, plugins })
      expect(await core.backfilled).toEqual(['zorbo'])
      expect(await recorded(core, 'zorbo')).toBe(true)
      await core.stop('test restart')
      core = undefined
      expect(ran).toEqual(['zorba', 'zorbo'])

      // `cli timeline backfill` runs it again, over the range it is given.
      expect(await backfillTimeline(config, 'zorba', { from: '2030-01-02' }, plugins)).toEqual({
        metrics: 1,
        events: 2,
      })
      expect(ran).toEqual(['zorba', 'zorbo', 'zorba'])
      await expect(backfillTimeline(config, 'zorbu', {}, plugins)).rejects.toThrow(CliError)
      expect(parseTimelineBackfillArgs(['zorba', '--to', '2030-01-01'])).toEqual({
        id: 'zorba',
        range: { to: '2030-01-01' },
      })
      expect(() => parseTimelineBackfillArgs(['zorba', '--from'])).toThrow(CliError)
    } finally {
      await core?.stop('test end')
      await home.cleanup()
    }
  })
})
