// No timeline row holds text, a name or media (#105, ADR-0086): a real core on a temp home with
// synthetic data in the five portals that write the timeline (the brain fixture's fortnight of
// Meal, Quit That and Weight, a few WHOOP days and one Physique check-in with a photo), every
// portal's backfill run by core's own start, then every row of both tables checked: its portal,
// its catalog entry and unit, an id or nothing as subject, a finite number or none, and no string
// that is a seeded name, note or photo. The tables' columns are pinned too, so a later text column
// fails here. Every value is made up.
import { mkdir } from 'node:fs/promises'
import {
  DATA_UNITS,
  isTimelineDay,
  TIMELINE_NAME,
  TIMELINE_SUBJECT,
  type DataEntry,
} from '@silas/sdk'
import { getTableColumns } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { checkins } from '../../../plugins/physique/server/schema.ts'
import { days as whoopDays } from '../../../plugins/whoop/server/schema.ts'
import { startCore, type RunningCore } from '../src/core.ts'
import { openDatabase } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { timelineEvents, timelineMetrics } from '../src/db/schema/core.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import { resolvePaths } from '../src/paths.ts'
import { PLUGINS } from '../src/plugins/plugins.gen.ts'
import { PluginRegistry } from '../src/plugins/registry.ts'
import { ProfileStore } from '../src/profile/store.ts'
import { fileProvider } from '../src/secrets/key-provider.ts'
import { dayKey } from '../src/time.ts'
import { CHECKIN, dayFrom, HABIT, PLAN, seedBrainHome } from './fixtures/brain-home.ts'
import { silentLogger, tempHome, testConfig } from './helpers.ts'

/** The five portals that write the timeline, in the plugins' order. */
const WRITERS = ['meal', 'physique', 'quit-that', 'weight', 'whoop'] as const
const FIVE = PLUGINS.filter((p) => (WRITERS as readonly string[]).includes(p.manifest.id))

/** The check-in's photo, as Physique keeps its name: it must never reach the timeline. */
const PHOTO = '20300313-073000-zorbfront.jpg'

/** A few WHOOP days, `ago` days before today, in whoop_days' own shape. */
const WHOOP = [
  { ago: 3, recovery: 64, strain: 11.2, sleepHours: 7.25, sleepPct: 82 },
  { ago: 2, recovery: 41, strain: 14.6, sleepHours: 5.9, sleepPct: 63 },
  { ago: 1, recovery: 78, strain: null, sleepHours: 8.1, sleepPct: 91 },
] as const

/** Every name and text the seeded rows hold: none may appear in a timeline row. */
const SEEDED_TEXT = [
  HABIT.name,
  ...PLAN.split,
  ...PLAN.groups.flatMap((g) => [g.name, ...g.items]),
  CHECKIN.note,
  'pending review',
  PHOTO,
]

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

/** Writes the synthetic rows into a new home, as the portals' own tables keep them. */
async function seed(home: string): Promise<void> {
  const paths = resolvePaths(home)
  await mkdir(home, { recursive: true })
  // As a dev core's first start would: the home's key, before its database.
  await fileProvider(paths.devMasterKey).loadOrCreateKey()
  const db = openDatabase(paths.db)
  try {
    await migrate(db.sqlite, [CORE_MIGRATIONS, ...new PluginRegistry(FIVE).migrationSources()])
    const profile = await ProfileStore.open(db, silentLogger())
    const today = dayKey(new Date(), profile.timeZone())
    await seedBrainHome(db.plugins, today)
    const p = db.plugins
    await p.batch([
      p.insert(whoopDays).values(
        WHOOP.map(({ ago, ...day }) => ({
          date: dayFrom(today, -ago),
          ...day,
          updatedAt: `${dayFrom(today, -ago)}T09:00:00.000Z`,
        })),
      ),
      p.insert(checkins).values({
        ord: 0,
        data: JSON.stringify({
          date: dayFrom(today, -CHECKIN.ago),
          saved_at: `${dayFrom(today, -CHECKIN.ago)}T07:30:00.000+00:00`,
          kind: 'checkin',
          weight: CHECKIN.lbs,
          note: CHECKIN.note,
          photos: [PHOTO],
          status: 'pending review',
          scores: null,
        }),
      }),
    ])
  } finally {
    db.close()
  }
}

/** The portal's metric and event entries, by `<kind>:<short name>`. */
function entriesOf(id: string): Map<string, DataEntry> {
  const def = FIVE.find((p) => p.manifest.id === id)
  return new Map(
    (def?.manifest.master?.knows?.data ?? [])
      .filter((e) => e.kind !== 'table')
      .map((e) => [`${e.kind}:${e.name.slice(id.length + 1)}`, e]),
  )
}

/** The rows' string values that are no seeded text, by what they are. */
function leaks(row: Record<string, unknown>): string[] {
  const strings = Object.values(row).filter((v): v is string => typeof v === 'string')
  return SEEDED_TEXT.filter((text) => strings.some((s) => s.includes(text)))
}

describe('the timeline rows of every writer (#105, ADR-0086)', () => {
  it('hold only declared kinds, ids, numbers, days and times: no name, note or photo', async () => {
    expect(FIVE.map((p) => p.manifest.id)).toEqual(WRITERS)
    const home = await tempHome()
    let core: RunningCore | undefined
    try {
      await seed(home.home)
      core = await startCore(testConfig(home.home), { stdout: false, plugins: FIVE })
      // Core's start runs each writer's backfill once, over everything its tables hold.
      expect(await core.backfilled).toEqual(WRITERS)
      const metrics = await core.db.orm.select().from(timelineMetrics)
      const events = await core.db.orm.select().from(timelineEvents)

      const counts = Object.fromEntries(
        WRITERS.map((id) => [
          id,
          {
            metrics: metrics.filter((r) => r.portal === id).length,
            events: events.filter((r) => r.portal === id).length,
          },
        ]),
      )
      for (const id of WRITERS) {
        const { metrics: m, events: e } = counts[id] ?? { metrics: 0, events: 0 }
        expect(m + e, `${id} wrote no row`).toBeGreaterThan(0)
      }

      for (const row of metrics) {
        expect(WRITERS).toContain(row.portal)
        const entry = entriesOf(row.portal).get(`metric:${row.metric}`)
        expect(entry, `${row.portal}.${row.metric} has no metric entry`).toBeDefined()
        expect(row.metric).toMatch(TIMELINE_NAME)
        expect(row.unit).toBe(entry?.unit)
        expect(row.subject === '' || TIMELINE_SUBJECT.test(row.subject)).toBe(true)
        expect(Number.isFinite(row.value)).toBe(true)
        expect(isTimelineDay(row.day)).toBe(true)
        expect(row.updatedAt).toMatch(ISO_UTC)
        expect(leaks(row)).toEqual([])
      }
      for (const row of events) {
        expect(WRITERS).toContain(row.portal)
        const entry = entriesOf(row.portal).get(`event:${row.kind}`)
        expect(entry, `${row.portal}.${row.kind} has no event entry`).toBeDefined()
        expect(row.kind).toMatch(TIMELINE_NAME)
        // An event with no number carries no unit; one with a number carries its entry's.
        expect(row.unit).toBe(row.value === null ? null : entry?.unit)
        expect(row.subject === '' || TIMELINE_SUBJECT.test(row.subject)).toBe(true)
        expect(row.value === null || Number.isFinite(row.value)).toBe(true)
        expect(row.id).toMatch(UUID_V7)
        expect(row.at).toMatch(ISO_UTC)
        expect(isTimelineDay(row.day)).toBe(true)
        expect(row.updatedAt).toMatch(ISO_UTC)
        expect(leaks(row)).toEqual([])
      }
      // Every unit is a catalog unit, never free text.
      const units = [...metrics, ...events].map((r) => r.unit).filter((u) => u !== null)
      expect(units.every((u) => (DATA_UNITS as readonly string[]).includes(u))).toBe(true)
    } finally {
      await core?.stop('test end')
      await home.cleanup()
    }
  }, 60_000)

  it('has no column beyond the ids, kinds, numbers, days and times the schema declares', async () => {
    const METRIC_COLUMNS = ['portal', 'metric', 'subject', 'day', 'value', 'unit', 'updated_at']
    const EVENT_COLUMNS = [
      'id',
      'portal',
      'kind',
      'subject',
      'at',
      'day',
      'value',
      'unit',
      'updated_at',
    ]
    const metricColumns = Object.values(getTableColumns(timelineMetrics)).map((c) => c.name)
    const eventColumns = Object.values(getTableColumns(timelineEvents)).map((c) => c.name)
    expect(metricColumns).toEqual(METRIC_COLUMNS)
    expect(eventColumns).toEqual(EVENT_COLUMNS)
    // And the migrated tables hold exactly those, in a database core migrated.
    const db = openDatabase(':memory:')
    try {
      await migrate(db.sqlite, [CORE_MIGRATIONS])
      const columns = (table: string) =>
        (db.sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(
          (c) => c.name,
        )
      expect(columns('timeline_metrics')).toEqual(METRIC_COLUMNS)
      expect(columns('timeline_events')).toEqual(EVENT_COLUMNS)
    } finally {
      db.close()
    }
  })
})
