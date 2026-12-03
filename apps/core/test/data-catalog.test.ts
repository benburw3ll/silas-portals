// The data catalog (#106): core's own entries cover every table core defines and name no other;
// the read side answers a portal's entries and classes and an action's classes; a memory fact's
// class defaults from its portal's catalog (ADR-0076 decision 6). Synthetic portals only.
import { readdir } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  DATA_CLASSES,
  DATA_GRANULARITIES,
  defineManifest,
  defineMaster,
  definePlugin,
  SDK_API_VERSION,
  type DataEntry,
} from '@silas/sdk'
import { getTableName, is } from 'drizzle-orm'
import { SQLiteTable } from 'drizzle-orm/sqlite-core'
import { describe, expect, it } from 'vitest'
import {
  actionClasses,
  classesOf,
  entriesOf,
  memoryClassDefault,
  mostSensitiveOf,
  type CatalogPlugin,
} from '../src/data-catalog/read.ts'
import { CORE_DATA } from '../src/db/schema/data-catalog.ts'
import { testApp } from './helpers.ts'

const schemaDir = new URL('../src/db/schema/', import.meta.url)

/** Every table core's schema files define. */
async function coreTables(): Promise<string[]> {
  const files = (await readdir(fileURLToPath(schemaDir))).filter(
    (f) => f.endsWith('.ts') && f !== 'data-catalog.ts',
  )
  const tables: string[] = []
  for (const file of files) {
    const mod = (await import(
      pathToFileURL(fileURLToPath(new URL(file, schemaDir))).href
    )) as Record<string, unknown>
    for (const value of Object.values(mod)) {
      if (is(value, SQLiteTable)) tables.push(getTableName(value))
    }
  }
  return tables
}

const entry = (name: string, cls: DataEntry['class'], readBy: string[] = []): DataEntry => ({
  name,
  kind: 'table',
  about: 'Synthetic rows for the test',
  granularity: 'moment',
  class: cls,
  readBy,
})

const portal = (id: string, data?: DataEntry[]): CatalogPlugin => ({
  manifest: { id, master: data === undefined ? {} : { knows: { data } } },
})

describe("core's entries", () => {
  it('give every core table one entry, and name no table core lacks', async () => {
    const tables = await coreTables()
    const names = CORE_DATA.map((e) => e.name)
    expect(tables.filter((t) => !names.includes(t))).toEqual([])
    expect(names.filter((n) => !tables.includes(n))).toEqual([])
    expect(new Set(names).size).toBe(names.length)
  })

  it('are tables with a known class and granularity, one line each; only secrets is secret', () => {
    for (const e of CORE_DATA) {
      expect(e.kind, e.name).toBe('table')
      expect(DATA_CLASSES, e.name).toContain(e.class)
      expect(DATA_GRANULARITIES, e.name).toContain(e.granularity)
      expect(e.about.length <= 120 && !/[\r\n]/.test(e.about), e.name).toBe(true)
    }
    expect(CORE_DATA.filter((e) => e.class === 'secret').map((e) => e.name)).toEqual(['secrets'])
    const perRow = CORE_DATA.filter((e) => e.perRow === true).map((e) => e.name)
    expect(perRow.sort()).toEqual([
      'daily_summary',
      'memory_facts',
      'timeline_events',
      'timeline_metrics',
    ])
  })
})

describe('the read side', () => {
  const plugins = [
    portal('zorbulon', [
      entry('zorbulon_moods', 'health', ['zorbulon.moods']),
      entry('zorbulon_rooms', 'general', ['zorbulon.moods', 'zorbulon.rooms']),
      entry('zorbulon_snaps', 'media', ['zorbulon.snap']),
    ]),
    portal('blip'),
  ]

  it("answers a portal's entries, classes and most sensitive class, and core's", () => {
    expect(entriesOf(plugins, 'zorbulon').map((e) => e.name)).toEqual([
      'zorbulon_moods',
      'zorbulon_rooms',
      'zorbulon_snaps',
    ])
    expect(classesOf(plugins, 'zorbulon')).toEqual(['general', 'health', 'media'])
    expect(mostSensitiveOf(plugins, 'zorbulon')).toBe('media')
    expect(entriesOf(plugins, 'core')).toBe(CORE_DATA)
    expect(mostSensitiveOf(plugins, 'core')).toBe('secret')
    // A portal with no entries, and one that isn't there, have none.
    expect(classesOf(plugins, 'blip')).toEqual([])
    expect(mostSensitiveOf(plugins, 'blip')).toBeNull()
    expect(entriesOf(plugins, 'nowhere')).toEqual([])
  })

  it("answers the classes an action's result carries, from every entry that names it", () => {
    expect(actionClasses(plugins, 'zorbulon.moods')).toEqual(['general', 'health'])
    expect(actionClasses(plugins, 'zorbulon.rooms')).toEqual(['general'])
    expect(actionClasses(plugins, 'assistant.memory')).toEqual(['media'])
    expect(actionClasses(plugins, 'zorbulon.unnamed')).toEqual([])
  })

  it("defaults a memory fact to its portal's most sensitive text class", () => {
    expect(memoryClassDefault(plugins, 'zorbulon')).toBe('health')
    const money = portal('coins', [entry('coins_a', 'finance'), entry('coins_b', 'media')])
    expect(memoryClassDefault([money], 'coins')).toBe('finance')
    // Activity, media and secret are never a fact's default; nor is anything for unknowns.
    const senses = portal('senses', [entry('senses_a', 'activity'), entry('senses_b', 'media')])
    expect(memoryClassDefault([senses], 'senses')).toBe('general')
    expect(memoryClassDefault(plugins, 'blip')).toBe('general')
    expect(memoryClassDefault(plugins, 'general')).toBe('general')
    expect(memoryClassDefault(plugins, 'nowhere')).toBe('general')
  })
})

describe("memory's class default (ADR-0076 decision 6)", () => {
  it("files a fact with no class under its portal's catalog class, and keeps one given", async () => {
    const moods = definePlugin({
      manifest: defineManifest({
        id: 'zorbulon',
        name: 'Zorbulon',
        version: '0.1.0',
        description: 'A synthetic portal for the data catalog test.',
        apiVersion: SDK_API_VERSION,
        noNamedEvents: 'Nothing happens here to wait for.',
        master: defineMaster({ knows: { data: [entry('zorbulon_moods', 'health')] } }),
      }),
    })
    const t = await testApp({ plugins: [moods] })
    const add = (text: string, body: object) =>
      t.call('POST', '/v1/memory', { token: t.admin, body: { text, ...body } })
    const fact = async (res: Response) =>
      ((await res.json()) as { fact: { sensitivity: string } }).fact.sensitivity
    expect(await fact(await add('Hums at noon', { portal: 'zorbulon' }))).toBe('health')
    expect(await fact(await add('Hums at dusk', { portal: 'general' }))).toBe('general')
    expect(
      await fact(await add('Hums at dawn', { portal: 'zorbulon', sensitivity: 'general' })),
    ).toBe('general')
  })
})
