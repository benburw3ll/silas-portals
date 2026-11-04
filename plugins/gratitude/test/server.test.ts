// The gratitude plugin on the server: shadow imports with parity and no AI, entries, exports,
// prompts and the reflection in write mode. Synthetic entries only; the export folder is
// fakeContext's in-memory one and v0.1's data folder a temporary one.
import type { ActionImpl, AiRequest, PluginLogger } from '@widgetbutler/sdk'
import { fakeContext } from '@widgetbutler/sdk/testing'
import { testDb } from '@widgetbutler/sdk/testing/db'
import { mkdirSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { add, reflect, today } from '../contract.ts'
import { gratitudePlugin } from '../server/index.ts'
import { CSV, MD_2025, MD_2026 } from './fixtures.ts'

const NOW = new Date('2026-01-02T22:00:00.000Z') // 16:00 in Chicago, on 2026-01-02
const bytes = (s: string) => new TextEncoder().encode(s)
const text = (b: Uint8Array | undefined) => new TextDecoder().decode(b)

let legacy: string
beforeEach(async () => {
  legacy = await mkdtemp(join(tmpdir(), 'wb-gratitude-'))
  await mkdir(join(legacy, 'data'))
  // As PowerShell's Set-Content -Encoding UTF8 writes them: with a BOM.
  await writeFile(
    join(legacy, 'data', 'gratitude-prompts.json'),
    `\uFEFF${JSON.stringify({ days: { '2026-01-02': ['One…', 'Two…', 'Three…'], '2026-01-01': ['Old…', 'Older…', 'Oldest…'] } })}`,
  )
  await writeFile(
    join(legacy, 'data', 'reflection-cache.json'),
    `\uFEFF${JSON.stringify({
      date: '2026-01-01',
      saved_at: '2026-01-01T20:00:00.0000000-06:00',
      count: 3,
      reflection: {
        headline: 'A good start.',
        going_for_you: ['x'],
        patterns_to_be_proud_of: ['y'],
        suggestions: ['z'],
        note: null,
      },
    })}`,
  )
})
afterEach(async () => {
  await rm(legacy, { recursive: true, force: true })
})

/** v0.1's Documents folder, as ctx.legacyDocuments: inside the temporary legacy root. */
const docs = () => join(legacy, 'Documents')

function setup(opts: { files?: Record<string, string> } = {}) {
  const instance = gratitudePlugin({ random: () => 0 })
  // An export folder the owner chose: only the plugin's own exports land in it.
  const files = new Map<string, Uint8Array>()
  mkdirSync(join(docs(), 'Gratitude'), { recursive: true })
  for (const [k, v] of Object.entries(opts.files ?? {})) {
    writeFileSync(join(docs(), 'Gratitude', k), v)
  }
  const db = testDb(instance.migrations)
  const logged: string[] = []
  const log: PluginLogger = {
    debug: (o, m) => logged.push(JSON.stringify([o, m])),
    info: (o, m) => logged.push(JSON.stringify([o, m])),
    warn: (o, m) => logged.push(JSON.stringify([o, m])),
    error: (o, m) => logged.push(JSON.stringify([o, m])),
  }
  const make = (mode: 'shadow' | 'write', json?: (r: AiRequest) => unknown) =>
    fakeContext({
      now: NOW,
      db,
      files,
      mode,
      log,
      legacyRoot: legacy,
      legacyDocuments: docs(),
      owner: { timeZone: 'America/Chicago' },
      ...(json === undefined ? {} : { json }),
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
  return { instance, files, db, make, action, job, logged }
}

const V01 = { 'gratitude-all.csv': CSV, 'gratitude-2025.md': MD_2025, 'gratitude-2026.md': MD_2026 }

describe('shadow mode', () => {
  it("mirrors v0.1's journal, prompts and reflection, and a second import changes nothing", async () => {
    const t = setup({ files: V01 })
    const f = t.make('shadow')
    await t.job('gratitude.import').run(f.job)
    await t.job('gratitude.import').run(f.job)
    expect(f.emitted).toHaveLength(1)

    const again = gratitudePlugin()
    const g = fakeContext({
      now: NOW,
      db: t.db,
      files: t.files,
      mode: 'shadow',
      legacyRoot: legacy,
      legacyDocuments: docs(),
    })
    await again.jobs[0]?.run(g.job)
    expect(g.emitted).toEqual([])

    const d = today.output.parse(await t.action('gratitude.today').run({}, t.make('shadow').ctx))
    expect(d).toMatchObject({
      mode: 'shadow',
      parity: { state: 'match', days: [] },
      today: '2026-01-02',
      slots: [null, null, 'Finishing the shelf'],
      prompts: ['One…', 'Two…', 'Three…'],
      promptsForToday: true,
      tracker: { lists: 3, things: 4, full: 0, streak: 3 },
      reflection: { date: '2026-01-01', count: 3, reflection: { headline: 'A good start.' } },
      nextDayAt: '2026-01-03T06:00:00.000Z',
    })
    expect(d.reflection?.reflection.note).toBeUndefined()
  })

  it('reports days that differ, and makes no AI call and writes nothing', async () => {
    const t = setup({ files: { ...V01, 'gratitude-2026.md': MD_2026.replace('shelf', 'table') } })
    const f = t.make('shadow')
    const d = today.output.parse(await t.action('gratitude.today').run({}, f.ctx))
    expect(d.parity).toMatchObject({ state: 'differs', days: ['2026-01-02'] })
    await t.action('gratitude.entries').run({}, f.ctx)
    await t.action('gratitude.pastDay').run({}, f.ctx)
    expect(f.asked).toEqual([])
    expect([add.mutates, reflect.mutates]).toEqual([true, true])
    expect(t.instance.jobs.map((j) => [j.name, j.mode])).toEqual([
      ['gratitude.import', 'shadow'],
      ['gratitude.export', 'write'],
      ['gratitude.prompts', 'write'],
    ])
    await expect(t.job('gratitude.export').run(f.job)).rejects.toMatchObject({ code: 'read_only' })
  })

  it("says so when v0.1's journal isn't there", async () => {
    const t = setup()
    const d = today.output.parse(await t.action('gratitude.today').run({}, t.make('shadow').ctx))
    expect(d.parity?.state).toBe('missing')
    expect(d.prompts).toEqual(['One…', 'Two…', 'Three…'])
  })
})

describe('write mode', () => {
  it('fills the next free slot, saves corrections, and exports both files in v0.1’s format', async () => {
    const t = setup({ files: V01 })
    await t.job('gratitude.import').run(t.make('shadow').job) // the final import at the cutover
    const f = t.make('write')
    const run = (input: object) => t.action('gratitude.add').run(input, f.ctx)
    expect(await run({ text: '  A long\nnap ' })).toEqual({
      saved: { date: '2026-01-02', number: 1, text: 'A long nap' },
    })
    expect(await run({ text: 'Soup "for once"' })).toMatchObject({ saved: { number: 2 } })
    await expect(run({ text: 'One too many' })).rejects.toMatchObject({ code: 'day_full' })
    expect(await run({ text: 'A longer nap', number: 1 })).toEqual({
      saved: { date: '2026-01-02', number: 1, text: 'A longer nap' },
      replaced: 'A long nap',
    })
    await expect(run({ text: ' \n ' })).rejects.toMatchObject({ code: 'empty_entry' })

    expect(text(t.files.get('gratitude-all.csv'))).toBe(
      `${CSV}2026-01-02,1,"A long nap",2026-01-02T16:00:00.000-06:00\n` +
        `2026-01-02,2,"Soup ""for once""",2026-01-02T16:00:00.000-06:00\n` +
        `2026-01-02,1,"(correction) A longer nap",2026-01-02T16:00:00.000-06:00\n`,
    )
    expect(text(t.files.get('gratitude-2026.md'))).toBe(
      `${MD_2026}1. A long nap\n2. Soup "for once"\n1. (correction) A longer nap\n`,
    )
    // An entry re-exports only its own year.
    expect(t.files.has('gratitude-2025.md')).toBe(false)
    expect(f.emitted.length).toBe(3)
  })

  it('reflects on a bounded summary, keeps it, and appends it to the day’s file', async () => {
    const t = setup({ files: V01 })
    await t.job('gratitude.import').run(t.make('shadow').job)
    const f = t.make('write', () => ({
      headline: 'Steady.',
      going_for_you: ['Friends'],
      patterns_to_be_proud_of: ['Finishing'],
      suggestions: ['Keep going'],
      note: '',
    }))
    t.files.set('reflections/reflection-2026-01-02.md', bytes('earlier\n'))
    const out = reflect.output.parse(await t.action('gratitude.reflect').run({}, f.ctx))
    expect(out).toEqual({
      date: '2026-01-02',
      savedAt: NOW.toISOString(),
      count: 4,
      reflection: {
        headline: 'Steady.',
        going_for_you: ['Friends'],
        patterns_to_be_proud_of: ['Finishing'],
        suggestions: ['Keep going'],
      },
    })
    const request = f.asked[0]
    expect(request).toMatchObject({
      model: 'claude-sonnet-5-5',
      effort: 'low',
      maxTokens: 3000,
      aboutOwner: true,
    })
    const content = request?.messages[0]?.content
    const prompt = typeof content === 'string' ? content : ''
    expect(prompt).toContain(
      'The journal so far: 3 days, 4 entries, 0 full days, a 3-day streak, writing since 2025-12-31.',
    )
    expect(prompt).toContain(
      'Your previous reflection: From 2026-01-01: {"headline":"A good start."',
    )
    expect(prompt).toContain('2026-01-01 #1: Coffee with an old friend')
    expect(prompt).not.toContain('Coffee with a friend, finally')
    expect(text(t.files.get('reflections/reflection-2026-01-02.md'))).toMatch(
      /^earlier\n\n---\n\n# Reflection 2026-01-02\n\n_Saved 2026-01-02 4:00 PM · based on 4 entries · claude-sonnet-5-5_\n\n\*\*Steady\.\*\*\n\n## What/,
    )
    const d = today.output.parse(await t.action('gratitude.today').run({}, f.ctx))
    expect(d.reflection?.reflection.headline).toBe('Steady.')
  })

  it("writes today's prompts once, avoiding recent ones, and tidies them", async () => {
    const t = setup()
    const f = t.make('write', () => ({
      prompts: ['A win today?', 'Someone kind...', 'A quality you like.'],
    }))
    // Yesterday's prompts exist, today's don't.
    await t.job('gratitude.import').run(t.make('shadow').job)
    t.db.delete((await import('../server/schema.ts')).prompts).run()
    await t.job('gratitude.prompts').run(f.job)
    await t.job('gratitude.prompts').run(f.job)
    expect(f.asked).toHaveLength(1)
    const d = today.output.parse(await t.action('gratitude.today').run({}, f.ctx))
    expect(d.prompts).toEqual(['A win today…', 'Someone kind…', 'A quality you like…'])
  })

  it('logs counts and states, never journal text', async () => {
    const t = setup({ files: V01 })
    await t.job('gratitude.import').run(t.make('shadow').job)
    const f = t.make('write', () => ({
      headline: 'Steady.',
      going_for_you: ['Friends'],
      patterns_to_be_proud_of: ['x'],
      suggestions: ['y'],
      note: '',
    }))
    await t.action('gratitude.add').run({ text: 'A secret sentence' }, f.ctx)
    await t.action('gratitude.reflect').run({}, f.ctx)
    const all = t.logged.join('\n')
    expect(t.logged.length).toBeGreaterThan(3)
    for (const secret of ['secret sentence', 'Coffee', 'shelf', 'Steady', 'Friends']) {
      expect(all).not.toContain(secret)
    }
  })
})
