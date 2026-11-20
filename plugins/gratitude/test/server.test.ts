// The gratitude plugin on the server: entries, exports, prompts and the reflection. Synthetic
// entries only; the export folder is fakeContext's in-memory one.
import type { ActionImpl, AiRequest, PluginDb, PluginLogger } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { reflect, today } from '../contract.ts'
import { gratitudePlugin } from '../server/index.ts'
import { entries, prompts, reflections } from '../server/schema.ts'
import { CSV, MD_2026, ROWS } from './fixtures.ts'

const NOW = new Date('2026-01-02T22:00:00.000Z') // 23:00 in Madrid, on 2026-01-02
const bytes = (s: string) => new TextEncoder().encode(s)
const text = (b: Uint8Array | undefined) => new TextDecoder().decode(b)

/** The fixture journal, earlier prompts and a reflection, as the tables hold them. */
async function seed(db: PluginDb, opts: { todaysPrompts?: boolean } = {}) {
  await db
    .insert(entries)
    .values(ROWS.map((r) => ({ ...r, savedAt: null, savedAtText: r.savedAt })))
  await db
    .insert(prompts)
    .values([
      { day: '2026-01-01', prompts: ['Old…', 'Older…', 'Oldest…'] },
      ...(opts.todaysPrompts === true
        ? [{ day: '2026-01-02', prompts: ['One…', 'Two…', 'Three…'] }]
        : []),
    ])
  await db.insert(reflections).values({
    day: '2026-01-01',
    savedAt: '2026-01-02T02:00:00.000Z',
    count: 3,
    model: null,
    reflection: {
      headline: 'A good start.',
      going_for_you: ['x'],
      patterns_to_be_proud_of: ['y'],
      suggestions: ['z'],
    },
    source: 'core',
  })
}

async function setup(opts: { seed?: boolean; todaysPrompts?: boolean } = {}) {
  const instance = gratitudePlugin({ random: () => 0 })
  // An export folder the owner chose: only the plugin's own exports land in it.
  const files = new Map<string, Uint8Array>()
  const db = testDb(instance.migrations)
  if (opts.seed !== false) await seed(db, opts)
  const logged: string[] = []
  const log: PluginLogger = {
    debug: (o, m) => logged.push(JSON.stringify([o, m])),
    info: (o, m) => logged.push(JSON.stringify([o, m])),
    warn: (o, m) => logged.push(JSON.stringify([o, m])),
    error: (o, m) => logged.push(JSON.stringify([o, m])),
  }
  const make = (json?: (r: AiRequest) => unknown) =>
    fakeContext({
      now: NOW,
      db,
      files,
      log,
      owner: { timeZone: 'Europe/Madrid' },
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

describe('the gratitude plugin', () => {
  it("shows today's slots, prompts, tracker and the latest reflection", async () => {
    const t = await setup({ todaysPrompts: true })
    const d = today.output.parse(await t.action('gratitude.today').run({}, t.make().ctx))
    expect(d).toMatchObject({
      today: '2026-01-02',
      slots: [null, null, 'Finishing the shelf'],
      prompts: ['One…', 'Two…', 'Three…'],
      promptsForToday: true,
      tracker: { lists: 3, things: 4, full: 0, streak: 3 },
      reflection: { date: '2026-01-01', count: 3, reflection: { headline: 'A good start.' } },
      nextDayAt: '2026-01-02T23:00:00.000Z',
    })
    expect(d.reflection?.reflection.note).toBeUndefined()
  })

  it('fills the next free slot, saves corrections, and exports both files in v0.1’s format', async () => {
    const t = await setup()
    const f = t.make()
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
      `${CSV}2026-01-02,1,"A long nap",2026-01-02T23:00:00.000+01:00\n` +
        `2026-01-02,2,"Soup ""for once""",2026-01-02T23:00:00.000+01:00\n` +
        `2026-01-02,1,"(correction) A longer nap",2026-01-02T23:00:00.000+01:00\n`,
    )
    expect(text(t.files.get('gratitude-2026.md'))).toBe(
      `${MD_2026}1. A long nap\n2. Soup "for once"\n1. (correction) A longer nap\n`,
    )
    // An entry re-exports only its own year.
    expect(t.files.has('gratitude-2025.md')).toBe(false)
    expect(f.emitted.filter((e) => e.topic === 'gratitude.updated')).toHaveLength(3)
    expect(f.emitted.filter((e) => e.topic === 'gratitude.added').map((e) => e.payload)).toEqual(
      [
        { slot: 1, replaced: false, filled: 2 },
        { slot: 2, replaced: false, filled: 3 },
        { slot: 1, replaced: true, filled: 3 },
      ].map((p) => ({ day: '2026-01-02', ...p, at: '2026-01-02T22:00:00.000Z' })),
    )
  })

  it('gives two entries saved at once a slot each, never the same one', async () => {
    const t = await setup()
    const f = t.make()
    const run = (input: object) => t.action('gratitude.add').run(input, f.ctx)
    const saved = await Promise.all([run({ text: 'Tea' }), run({ text: 'Rain' })])
    expect(saved).toEqual([
      { saved: { date: '2026-01-02', number: 1, text: 'Tea' } },
      { saved: { date: '2026-01-02', number: 2, text: 'Rain' } },
    ])
    const d = today.output.parse(await t.action('gratitude.today').run({}, f.ctx))
    expect(d.slots).toEqual(['Tea', 'Rain', 'Finishing the shelf'])
  })

  it('reflects on a bounded summary, keeps it, and appends it to the day’s file', async () => {
    const t = await setup()
    const f = t.make(() => ({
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
      /^earlier\n\n---\n\n# Reflection 2026-01-02\n\n_Saved 2026-01-02 11:00 PM · based on 4 entries · claude-sonnet-5-5_\n\n\*\*Steady\.\*\*\n\n## What/,
    )
    const d = today.output.parse(await t.action('gratitude.today').run({}, f.ctx))
    expect(d.reflection?.reflection.headline).toBe('Steady.')
  })

  it("writes today's prompts once, avoiding recent ones, and tidies them", async () => {
    const t = await setup()
    const f = t.make(() => ({
      prompts: ['A win today?', 'Someone kind...', 'A quality you like.'],
    }))
    await t.job('gratitude.prompts').run(f.job)
    await t.job('gratitude.prompts').run(f.job)
    expect(f.asked).toHaveLength(1)
    const d = today.output.parse(await t.action('gratitude.today').run({}, f.ctx))
    expect(d.prompts).toEqual(['A win today…', 'Someone kind…', 'A quality you like…'])
  })

  it('logs counts and states, never journal text', async () => {
    const t = await setup()
    const f = t.make(() => ({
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
