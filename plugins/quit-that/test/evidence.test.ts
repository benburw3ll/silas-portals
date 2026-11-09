// Quit That's evidence library (#444): import, review, the check-in's pick and its Telegram text,
// over an in-memory database with synthetic habits, research and a fake clock.
import type { ActionContract, PluginContext } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import {
  addHabit,
  checkIn,
  evidence,
  importEvidence,
  log,
  reviewEvidence,
  setBenefits,
  type EvidenceItem,
} from '../contract.ts'
import { pickEvidence } from '../server/evidence.ts'
import { quitThatPlugin } from '../server/index.ts'

const T0 = new Date('2026-03-03T15:00:00.000Z')
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000)

function setup() {
  const instance = quitThatPlugin()
  const db = testDb(instance.migrations)
  const make = (now = T0) => fakeContext({ now, db, owner: { timeZone: 'UTC' } })
  const call = async <C extends ActionContract>(
    contract: C,
    input: z.input<C['input']>,
    ctx: PluginContext = make().ctx,
  ): Promise<z.output<C['output']>> => {
    const found = instance.actions.find((a) => a.contract.name === contract.name)
    if (found === undefined) throw new Error(contract.name)
    const out = await found.run(contract.input.parse(input), ctx)
    return contract.output.parse(out) as z.output<C['output']>
  }
  const command = instance.commands[0]
  if (command === undefined) throw new Error('no command')
  return { make, call, command }
}

/** A synthetic research item; `n` picks its claim and link. */
const item = (n: number, more: Record<string, unknown> = {}) => ({
  claim: `Example claim ${String(n)}.`,
  fromMinutes: 60,
  toMinutes: 240,
  kind: 'mental',
  topic: 'benefit',
  strength: 'moderate',
  source: {
    title: `Example Study ${String(n)}`,
    year: 2020,
    url: `https://example.org/paper-${String(n)}`,
  },
  ...more,
})

describe('quit-that.importEvidence and reviewEvidence', () => {
  it('stores items as proposed, refuses one without a source, and never replaces an approved one', async () => {
    const { call, make } = setup()
    const a = await call(addHabit, { name: 'Habit A' })
    const f = make()
    const first = await call(
      importEvidence,
      {
        habit: 'Habit A',
        items: [
          item(1),
          item(2, { source: undefined }),
          item(3, {
            source: { title: 'Example Study 3', year: 2021, url: 'http://example.org/c' },
          }),
          item(4, { fromMinutes: 300 }),
          item(5, { claim: '  Example\nclaim   5. ' }),
          'not an item',
          item(1),
          item(7, {
            source: { title: 'Example Study 7', year: 2020, url: 'https://a@example.org' },
          }),
          item(8, {
            source: { title: 'Example Study 8', year: '2020', url: 'https://example.org' },
          }),
        ],
      },
      f.ctx,
    )
    expect(first).toEqual({
      added: 2,
      skipped: 1,
      refused: [
        { index: 1, reason: 'no source' },
        { index: 2, reason: 'not https' },
        { index: 3, reason: 'window ends before it starts' },
        { index: 5, reason: 'not an item' },
        { index: 7, reason: 'link has a user' },
        { index: 8, reason: 'bad source year' },
      ],
    })
    expect(f.emitted.map((e) => e.topic)).toEqual(['quit-that.updated'])
    const listed = (await call(evidence, { habit: a.id })).items
    expect(listed.map((i) => [i.claim, i.status, i.reviewedAt])).toEqual([
      ['Example claim 5.', 'proposed', null],
      ['Example claim 1.', 'proposed', null],
    ])

    const one = listed.find((i) => i.claim === 'Example claim 1.')
    if (one === undefined) throw new Error('no item')
    const approved = await call(reviewEvidence, { id: one.id, status: 'approved' }, make(at(5)).ctx)
    expect([approved.status, approved.reviewedAt]).toEqual(['approved', at(5).toISOString()])

    // A re-run: the same claim and link are skipped, the approved one stays as it was.
    const again = await call(
      importEvidence,
      { habit: a.id, items: [item(1, { strength: 'weak' }), item(6)] },
      make(at(10)).ctx,
    )
    expect(again).toEqual({ added: 1, skipped: 1, refused: [] })
    const kept = (await call(evidence, { habit: a.id, status: 'approved' })).items
    expect(kept).toEqual([approved])

    // Changing a decision is allowed; an unknown id is refused.
    const rejected = await call(reviewEvidence, { id: one.id, status: 'rejected' })
    expect(rejected.status).toBe('rejected')
    await expect(call(reviewEvidence, { id: 999, status: 'approved' })).rejects.toThrow(
      'That research item is gone.',
    )
  })

  it('writes nothing and emits nothing when every item is refused', async () => {
    const { call, make } = setup()
    await call(addHabit, { name: 'Habit A' })
    const f = make()
    const out = await call(
      importEvidence,
      { habit: 'Habit A', items: [item(1, { source: { title: 'Example Study 1', year: 2020 } })] },
      f.ctx,
    )
    expect(out).toEqual({ added: 0, skipped: 0, refused: [{ index: 0, reason: 'no source link' }] })
    expect(f.emitted).toEqual([])
    expect((await call(evidence, { habit: 'Habit A' })).items).toEqual([])
  })
})

type Item = z.output<typeof EvidenceItem>
const SOURCE = { title: 'Example Study', year: 2020, url: 'https://example.org/paper-a' }
const BASE = { habitId: 'aaaa0001', kind: 'mental', topic: 'benefit', source: SOURCE } as const
const WHEN = { createdAt: T0.toISOString(), reviewedAt: T0.toISOString() }

/** An approved benefit item for the pick, with a window and a strength. */
const approved = (id: number, from: number, to: number, more: Partial<Item> = {}): Item => ({
  ...{ ...BASE, ...WHEN, id, claim: `Example claim ${String(id)}.`, strength: 'moderate' },
  ...{ fromMinutes: from, toMinutes: to, status: 'approved' },
  ...more,
})

describe('the check-in’s pick', () => {
  it('prefers what holds now, then the stronger, the narrower; else the next with how long', () => {
    const items = [
      approved(1, 60, 600, { strength: 'weak' }),
      approved(2, 0, 120, { strength: 'strong' }),
      approved(3, 30, 90, { strength: 'strong' }),
      approved(4, 1000, 2000, { strength: 'weak' }),
      approved(5, 1000, 1500, { strength: 'strong' }),
      approved(6, 900, 950, { topic: 'recovery', strength: 'strong' }),
      approved(7, 700, 800, { status: 'proposed', strength: 'strong' }),
      approved(8, 700, 800, { status: 'rejected', strength: 'strong' }),
      approved(9, 800, 900, { strength: 'weak' }),
      approved(10, 30, 90, { strength: 'strong' }),
    ]
    // At 60, 1, 2, 3 and 10 hold: strong beats weak, the narrower window, then the lower id.
    expect(pickEvidence(items, 60)?.id).toBe(3)
    expect(pickEvidence(items, 100)).toMatchObject({ id: 2, inMinutes: 0 })
    expect(pickEvidence(items, 300)).toMatchObject({ id: 1, inMinutes: 0 })
    // Nothing holds at 650: the sooner 9 beats the stronger 5; unapproved and recovery never.
    expect(pickEvidence(items, 650)).toMatchObject({ id: 9, inMinutes: 150 })
    // At 950 4 and 5 both start at 1000: the stronger 5.
    expect(pickEvidence(items, 950)).toMatchObject({ id: 5, inMinutes: 50 })
    expect(pickEvidence(items, 2500)).toBeNull()
    expect(pickEvidence(items, null)).toBeNull()
  })

  it('shows the approved item in the check-in, and the drafted benefits when none fits', async () => {
    const { call, make, command } = setup()
    const a = await call(addHabit, { name: 'Habit A', plan: { startLimit: 3 } })
    await call(setBenefits, {
      habit: a.id,
      benefits: [{ afterMinutes: 30, kind: 'mental', text: 'Calmer.' }],
    })
    // Research text may hold Markdown and markup; it stays plain text.
    const title = 'Example **Study** <A>'
    await call(importEvidence, {
      habit: a.id,
      items: [
        item(1, { source: { title, year: 2020, url: 'https://example.org/paper-a?x=1&y=2' } }),
      ],
    })
    const [one] = (await call(evidence, { habit: a.id })).items
    await call(reviewEvidence, { id: one?.id ?? 0, status: 'approved' })
    await call(log, { habit: a.id }, make(T0).ctx)

    const later = make(at(90)).ctx
    const s = await call(checkIn, { habit: a.id }, later)
    expect(s.evidence).toEqual({
      id: one?.id,
      claim: 'Example claim 1.',
      kind: 'mental',
      strength: 'moderate',
      source: { title, year: 2020, url: 'https://example.org/paper-a?x=1&y=2' },
      inMinutes: 0,
    })
    const text = (await command.run(`c ${a.id}`, later)).text
    const block = text.slice(text.indexOf('**If you wait:**')).split('\n')
    const zwsp = String.fromCharCode(0x200b)
    expect(block).toEqual([
      '**If you wait:**',
      '- ✓ Now: Example claim 1.',
      `Moderate evidence: Example *${zwsp}*${zwsp}Study*${zwsp}*${zwsp} <A> (2020)`,
      'https://example.org/paper-a?x=1&y=2',
    ])

    // Before the window: the same item, with how long to go.
    expect((await call(checkIn, { habit: a.id }, make(at(20)).ctx)).evidence?.inMinutes).toBe(40)
    // Past every window: no pick, and the drafted benefits show as before.
    const past = await call(checkIn, { habit: a.id }, make(at(300)).ctx)
    expect(past.evidence).toBeNull()
    expect(past.benefits.earned.map((b) => b.text)).toEqual(['Calmer.'])
    expect((await command.run(`c ${a.id}`, make(at(300)).ctx)).text).toContain(
      '- ✓ Already (30 min): Calmer.',
    )
  })
})
