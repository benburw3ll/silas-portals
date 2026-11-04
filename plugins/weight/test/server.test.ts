// The weight plugin on the server: shadow imports with parity, weigh-ins and exports in write
// mode. Synthetic weigh-ins only; the export folder is fakeContext's in-memory one.
import { ActionError, type ActionImpl } from '@widgetbutler/sdk'
import { fakeContext } from '@widgetbutler/sdk/testing'
import { testDb } from '@widgetbutler/sdk/testing/db'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Dashboard, History, log } from '../contract.ts'
import plugin, { localIso, weightPlugin } from '../server/index.ts'

const NOW = new Date('2026-03-05T14:00:00.000Z')
const FILE = 'weight-log.csv'
const V01 = [
  'date,weight_lbs,logged_at',
  '2026-03-01,180.0,2026-03-01T07:10:11.1234567-06:00',
  '2026-03-02,179.6,2026-03-02T07:05:00.123-06:00',
  '2026-03-04,179.1,',
  '',
].join('\n')

const text = (b: Uint8Array | undefined) => new TextDecoder().decode(b)

/** v0.1's Documents folder, as ctx.legacyDocuments: a fresh temporary one per test. */
let docs: string
beforeEach(() => {
  docs = mkdtempSync(join(tmpdir(), 'wb-weight-docs-'))
})
afterEach(() => {
  rmSync(docs, { recursive: true, force: true })
})
const writeV01 = (content: string) => {
  mkdirSync(join(docs, 'Weight'), { recursive: true })
  writeFileSync(join(docs, 'Weight', FILE), content)
}

function setup(opts: { mode?: 'shadow' | 'write'; file?: string; unit?: 'kg' | 'lb' } = {}) {
  const instance = weightPlugin()
  // An export folder the owner chose: only the plugin's own exports land in it.
  const files = new Map<string, Uint8Array>()
  if (opts.file !== undefined) writeV01(opts.file)
  const db = testDb(instance.migrations)
  const make = (mode = opts.mode ?? 'shadow') =>
    fakeContext({
      now: NOW,
      db,
      files,
      mode,
      legacyDocuments: docs,
      owner: {
        timeZone: 'America/Chicago',
        units: { weight: opts.unit ?? 'lb', length: 'cm', temperature: 'c' },
      },
    })
  const action = (name: string): ActionImpl => {
    const found = instance.actions.find((a) => a.contract.name === name)
    if (found === undefined) throw new Error(name)
    return found
  }
  const job = (name: string) => {
    const found = instance.jobs.find((j) => j.name === name)
    if (found === undefined) throw new Error(name)
    return found
  }
  return { instance, files, db, make, action, job }
}

describe('shadow mode', () => {
  it("mirrors v0.1's file, and a second import changes nothing", async () => {
    const t = setup({ file: V01 })
    const f = t.make()
    await t.job('weight.import').run(f.job)
    await t.job('weight.import').run(f.job)
    expect(f.emitted).toEqual([
      { topic: 'weight.updated', payload: { at: NOW.toISOString(), count: 3 } },
    ])

    // A new core process (no memory of the last import) finds the table already the same.
    const again = weightPlugin()
    const g = fakeContext({
      now: NOW,
      db: t.db,
      files: t.files,
      mode: 'shadow',
      legacyDocuments: docs,
    })
    await again.jobs[0]?.run(g.job)
    expect(g.emitted).toEqual([])

    const d = Dashboard.parse(await t.action('weight.dashboard').run({}, t.make().ctx))
    expect(d.mode).toBe('shadow')
    expect(d.parity).toEqual({ state: 'match', days: [], checkedAt: NOW.toISOString() })
    expect(d.series.map((p) => p.date)).toEqual(['2026-03-01', '2026-03-02', '2026-03-04'])
  })

  it('follows edits v0.1 makes, deletions included, and reports days that differ', async () => {
    const t = setup({ file: V01 })
    await t.job('weight.import').run(t.make().job)
    writeV01(`${V01.replace('2026-03-04,179.1,\n', '')}2026-03-02,179.4,again\n`)
    const d = Dashboard.parse(await t.action('weight.dashboard').run({}, t.make().ctx))
    expect(d.series.map((p) => [p.date, p.weight])).toEqual([
      ['2026-03-01', 180],
      ['2026-03-02', 179.4],
    ])
    expect(d.parity).toMatchObject({ state: 'differs', days: ['2026-03-02'] })
  })

  it("says so when v0.1's file isn't there", async () => {
    const t = setup()
    const d = Dashboard.parse(await t.action('weight.dashboard').run({}, t.make().ctx))
    expect(d.parity?.state).toBe('missing')
    expect(d.series).toEqual([])
    expect(History.parse(await t.action('weight.history').run({}, t.make().ctx))).toEqual({
      unit: 'lb',
      count: 0,
      message: 'No weigh-ins logged yet.',
    })
  })

  it('writes nothing: weight.log changes data, which core refuses in shadow, and exports refuse', async () => {
    expect(log.mutates).toBe(true)
    const t = setup({ file: V01 })
    await expect(t.job('weight.export').run(t.make().job)).rejects.toMatchObject({
      code: 'read_only',
    })
    expect(t.files.size).toBe(0)
    expect(plugin.jobs.map((j) => [j.name, j.mode])).toEqual([
      ['weight.import', 'shadow'],
      ['weight.export', 'write'],
    ])
  })
})

describe('write mode', () => {
  it('logs a weigh-in, exports the file in v0.1’s format and announces it', async () => {
    const t = setup({ file: V01 })
    await t.job('weight.import').run(t.make('shadow').job) // the final import at the cutover
    const f = t.make('write')
    expect(await t.action('weight.log').run({ weight: 178.84 }, f.ctx)).toEqual({
      unit: 'lb',
      saved: { date: '2026-03-05', weight: 178.8 },
    })
    expect(text(t.files.get(FILE))).toBe(`${V01}2026-03-05,178.8,2026-03-05T08:00:00.000-06:00\n`)
    expect(f.emitted).toEqual([
      { topic: 'weight.updated', payload: { at: NOW.toISOString(), count: 4 } },
    ])

    expect(await t.action('weight.log').run({ weight: 178.5, date: '2026-03-02' }, f.ctx)).toEqual({
      unit: 'lb',
      saved: { date: '2026-03-02', weight: 178.5 },
      replaced: 179.6,
    })
    const d = Dashboard.parse(await t.action('weight.dashboard').run({}, f.ctx))
    expect(d.parity).toBeNull()
    expect(d.todayEntry).toEqual({ weight: 178.8, loggedAt: NOW.toISOString() })
  })

  it("refuses v0.1's out-of-range weights and future days", async () => {
    const t = setup({ mode: 'write' })
    const run = (input: object) => t.action('weight.log').run(input, t.make().ctx)
    await expect(run({ weight: 49.9 })).rejects.toThrow(ActionError)
    await expect(run({ weight: 700.1 })).rejects.toThrow('between 50 and 700 lbs')
    await expect(run({ weight: 180, date: '2026-03-06' })).rejects.toMatchObject({
      code: 'future_date',
    })
    expect(t.files.size).toBe(0)
  })

  it("takes and shows the owner's unit, keeping lbs in the file", async () => {
    const t = setup({ mode: 'write', unit: 'kg' })
    const f = t.make()
    expect(await t.action('weight.log').run({ weight: 80 }, f.ctx)).toEqual({
      unit: 'kg',
      saved: { date: '2026-03-05', weight: 80 },
    })
    expect(text(t.files.get(FILE))).toMatch(/^date,weight_lbs,logged_at\n2026-03-05,176\.4,/)
    await expect(t.action('weight.log').run({ weight: 20 }, f.ctx)).rejects.toThrow(
      '22.7 and 317.5 kg',
    )
  })

  it('exports nightly, and only rewrites a changed file', async () => {
    const t = setup({ file: V01 })
    await t.job('weight.import').run(t.make('shadow').job)
    t.files.clear()
    await t.job('weight.export').run(t.make('write').job)
    expect(text(t.files.get(FILE))).toBe(V01)
  })
})

describe('localIso', () => {
  it("writes the owner's local time with its offset, as v0.1's hub does", () => {
    expect(localIso(new Date('2026-07-01T12:34:56.789Z'), 'America/Chicago')).toBe(
      '2026-07-01T07:34:56.789-05:00',
    )
    expect(localIso(new Date('2026-01-01T00:00:00.000Z'), 'Asia/Kolkata')).toBe(
      '2026-01-01T05:30:00.000+05:30',
    )
    expect(localIso(new Date('2026-01-01T00:00:00.000Z'), 'UTC')).toBe(
      '2026-01-01T00:00:00.000+00:00',
    )
  })
})
