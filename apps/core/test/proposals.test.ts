// The proposals inbox (#148): nothing applies without Approve, on a fake clock, a synthetic
// portal and the fake AI client. Synthetic names only.
import {
  defineAction,
  defineManifest,
  definePlugin,
  implement,
  SDK_API_VERSION,
  type PluginDef,
} from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { proposals as proposalsTable } from '../src/db/schema/core.ts'
import { ProposalError, SWEPT, type ProposeInput } from '../src/proposals/service.ts'
import { changeLine } from '../src/proposals/words.ts'
import { testApp, type TestApp } from './helpers.ts'

const glow = defineAction({
  name: 'zorbulon.glow',
  description: 'Reads a synthetic lamp.',
  input: z.object({ lamp: z.string() }),
  output: z.object({ ok: z.boolean() }),
  mutates: false,
})
const paint = defineAction({
  name: 'zorbulon.paint',
  description: 'Paints a synthetic wall.',
  input: z.object({ wall: z.string() }),
  output: z.object({ ok: z.boolean() }),
  mutates: true,
})

const zorbulon: PluginDef = definePlugin({
  manifest: defineManifest({
    id: 'zorbulon',
    name: 'Example Portal',
    version: '0.0.0',
    description: 'A synthetic portal.',
    apiVersion: SDK_API_VERSION,
  }),
  actions: [implement(glow, () => ({ ok: true })), implement(paint, () => ({ ok: true }))],
})

let clock = new Date('2026-03-20T12:00:00.000Z')
const now = () => clock

async function app(): Promise<TestApp> {
  clock = new Date('2026-03-20T12:00:00.000Z')
  return await testApp({ plugins: [zorbulon], now, automations: true })
}

const rule = (text = 'Say hello to Zorbulon first.'): ProposeInput => ({
  kind: 'rule',
  from: 'silas',
  title: "Greet Zorbulon's crew",
  why: 'Zorbulon asked twice.',
  payload: { text },
})

const automation = (call = 'zorbulon.glow', title = "Zorbulon's hall light"): ProposeInput => ({
  kind: 'automation',
  portal: 'zorbulon',
  from: 'silas',
  title,
  why: 'Asked for every evening this week.',
  payload: {
    title,
    spec: {
      trigger: { at: '19:00' },
      actions: [{ call, input: call === 'zorbulon.glow' ? { lamp: 'hall' } : { wall: 'north' } }],
    },
  },
})

const events = async (t: TestApp, id: number) => (await t.proposals.events(id)).map((e) => e.event)
const ruleTexts = (t: TestApp) =>
  t.assistant.store
    .get()
    .rules.filter((r) => r.from === 'silas')
    .map((r) => r.text)
const code = async (p: Promise<unknown>) => {
  try {
    await p
    return 'ok'
  } catch (err) {
    return err instanceof ProposalError ? err.code : String(err)
  }
}

describe('proposals change nothing until Approve (#148)', () => {
  it('a rule applies on Approve, as Silas’s, with its events', async () => {
    const t = await app()
    const p = await t.proposals.propose(rule(), 'silas')
    expect(p.state).toBe('pending')
    expect(ruleTexts(t)).toEqual([])
    const after = await t.proposals.approve(p.id, 'hub')
    expect(after).toMatchObject({ state: 'approved', decidedWhere: 'hub', reason: null })
    expect(ruleTexts(t)).toEqual(['Say hello to Zorbulon first.'])
    expect(await events(t, p.id)).toEqual(['created', 'approved', 'applied'])
  })

  it('an automation applies on Approve, switched on when every call is auto', async () => {
    const t = await app()
    const p = await t.proposals.propose(automation(), 'silas')
    expect(await t.automations?.list()).toEqual([])
    await t.proposals.approve(p.id, 'telegram')
    const [made] = (await t.automations?.list()) ?? []
    expect(made).toMatchObject({ id: 'core.zorbulonsHallLight', source: 'proposal', on: true })
    expect(await events(t, p.id)).toEqual(['created', 'approved', 'applied'])
  })

  it('an automation whose call may only ask applies switched off, with the reason', async () => {
    const t = await app()
    const p = await t.proposals.propose(automation('zorbulon.paint', 'Zorbulon paints'), 'silas')
    const after = await t.proposals.approve(p.id, 'hub')
    const reason = 'created switched off: zorbulon.paint needs an OK (may: ask)'
    expect(after).toMatchObject({ state: 'approved', reason })
    expect((await t.automations?.list())?.[0]).toMatchObject({ on: false })
    const applied = (await t.proposals.events(p.id)).find((e) => e.event === 'applied')
    expect(applied?.detail).toBe(reason)
  })

  it('a failing apply is failed with its reason and leaves no automation', async () => {
    const t = await app()
    const p = await t.proposals.propose(automation('zorbulon.nothing', 'Zorbulon nothing'), 'silas')
    const after = await t.proposals.approve(p.id, 'hub')
    expect(after.state).toBe('failed')
    expect(after.reason).toContain('zorbulon.nothing')
    expect(await events(t, p.id)).toEqual(['created', 'approved', 'apply-failed'])
    expect(await t.automations?.list()).toEqual([])
  })

  it('a second approve answers not_pending and applies once', async () => {
    const t = await app()
    const p = await t.proposals.propose(rule(), 'silas')
    const [a, b] = await Promise.all([
      code(t.proposals.approve(p.id, 'telegram')),
      code(t.proposals.approve(p.id, 'hub')),
    ])
    expect([a, b].sort()).toEqual(['not_pending', 'ok'])
    expect(await code(t.proposals.approve(p.id, 'hub'))).toBe('not_pending')
    expect(ruleTexts(t)).toHaveLength(1)
    expect(await events(t, p.id)).toEqual(['created', 'approved', 'applied'])
  })
})

describe('reject, expire and edit (#148)', () => {
  it('reject leaves its event and applies nothing', async () => {
    const t = await app()
    const p = await t.proposals.propose(rule(), 'silas')
    expect((await t.proposals.reject(p.id, 'telegram')).state).toBe('rejected')
    expect(await events(t, p.id)).toEqual(['created', 'rejected'])
    expect(await code(t.proposals.approve(p.id, 'hub'))).toBe('not_pending')
    expect(ruleTexts(t)).toEqual([])
  })

  it('expires after 7 days: expireDue marks it, and approving answers expired', async () => {
    const t = await app()
    const p = await t.proposals.propose(rule(), 'silas')
    const q = await t.proposals.propose(rule('Zorbulon waves.'), 'silas')
    clock = new Date('2026-03-27T11:59:59.000Z')
    expect(await t.proposals.expireDue()).toEqual([])
    clock = new Date('2026-03-27T12:00:00.000Z')
    expect((await t.proposals.expireDue()).map((r) => r.id)).toEqual([p.id, q.id])
    expect(await events(t, p.id)).toEqual(['created', 'expired'])
    expect(await code(t.proposals.approve(p.id, 'hub'))).toBe('not_pending')
    expect(ruleTexts(t)).toEqual([])
  })

  it('an approve after the expiry but before the job answers expired and marks it', async () => {
    const t = await app()
    const p = await t.proposals.propose(rule(), 'silas')
    clock = new Date('2026-03-28T00:00:00.000Z')
    expect(await code(t.proposals.approve(p.id, 'hub'))).toBe('expired')
    expect((await t.proposals.get(p.id))?.state).toBe('expired')
    expect(ruleTexts(t)).toEqual([])
  })

  it('edit makes a new proposal that supersedes the old one', async () => {
    const t = await app()
    const p = await t.proposals.propose(rule(), 'silas')
    const n = await t.proposals.edit(p.id, { payload: { text: 'Say hi to Zorbulon.' } }, 'hub')
    expect(n).toMatchObject({ state: 'pending', replaces: p.id, from: 'silas' })
    expect((await t.proposals.get(p.id))?.state).toBe('superseded')
    expect(await events(t, p.id)).toEqual(['created', 'edited'])
    expect((await t.proposals.events(p.id))[1]?.detail).toBe(`superseded by ${String(n.id)}`)
    expect(await events(t, n.id)).toEqual(['created'])
    expect(await code(t.proposals.edit(p.id, { title: 'Again' }, 'hub'))).toBe('not_pending')
  })

  it('an edit of the title alone is no duplicate; a revision keeps its kind and source', async () => {
    const t = await app()
    const p = await t.proposals.propose(rule(), 'silas')
    const n = await t.proposals.edit(p.id, { title: 'Greet Zorbulon' }, 'hub')
    expect(n.payload).toBe(p.payload)
    const other = { ...rule('Zorbulon waves.'), from: 'portal:zorbulon', replaces: n.id }
    expect(await code(t.proposals.propose(other, 'portal'))).toBe('invalid_proposal')
    expect((await t.proposals.get(n.id))?.state).toBe('pending')
  })
})

describe('the limits (#148)', () => {
  it('at most 3 a day from Silas, by the owner’s day; a revision does not count', async () => {
    const t = await app()
    // UTC+14: 09:00Z is 23:00 on the owner's 20th; 10:30Z is 00:30 on the 21st, the same UTC day.
    await t.profile.update({ timeZone: 'Pacific/Kiritimati' })
    clock = new Date('2026-03-20T09:00:00.000Z')
    const ids: number[] = []
    for (const n of [1, 2, 3])
      ids.push((await t.proposals.propose(rule(`Zorbulon ${String(n)}.`), 'silas')).id)
    expect(await code(t.proposals.propose(rule('Zorbulon 4.'), 'silas'))).toBe('daily_limit')
    // A portal's own don't count against Silas's.
    expect(
      await code(
        t.proposals.propose({ ...rule('Zorbulon 5.'), from: 'portal:zorbulon' }, 'portal'),
      ),
    ).toBe('ok')
    expect(
      await code(t.proposals.propose({ ...rule('Zorbulon 6.'), replaces: ids[0] ?? 0 }, 'silas')),
    ).toBe('ok')
    // An owner's edit of one of Silas's keeps it Silas's, and doesn't use up his day either.
    expect(await code(t.proposals.edit(ids[1] ?? 0, { title: 'Zorbulon, again' }, 'hub'))).toBe(
      'ok',
    )
    expect(await code(t.proposals.propose(rule('Zorbulon 4.'), 'silas'))).toBe('daily_limit')
    clock = new Date('2026-03-20T10:30:00.000Z')
    expect(await code(t.proposals.propose(rule('Zorbulon 7.'), 'silas'))).toBe('ok')
  })

  it('at most 20 pending, and 5 from one portal', async () => {
    const t = await app()
    const from = (n: number) => ({
      ...rule(`Zorbulon ${String(n)}.`),
      from: `portal:p${String(n % 4)}`,
    })
    for (let n = 0; n < 20; n++) await t.proposals.propose(from(n), 'portal')
    expect(await code(t.proposals.propose({ ...from(20), from: 'portal:other' }, 'portal'))).toBe(
      'too_many_pending',
    )
    await t.proposals.reject(1, 'hub')
    expect(await code(t.proposals.propose(from(21), 'portal'))).toBe('too_many_pending')
    // The refusal names the limit that was reached: this portal's five, not the inbox's twenty.
    await expect(t.proposals.propose(from(21), 'portal')).rejects.toThrow(
      'Too many proposals are waiting. 5 from this source',
    )
    expect(await code(t.proposals.propose({ ...from(25), from: 'portal:other' }, 'portal'))).toBe(
      'ok',
    )
  })

  it('a source revising its own: 10 a day, and never an expired one', async () => {
    const t = await app()
    let id = (await t.proposals.propose(rule('Zorbulon 0.'), 'silas')).id
    for (let n = 1; n <= 10; n++) {
      id = (await t.proposals.propose({ ...rule(`Zorbulon ${String(n)}.`), replaces: id }, 'silas'))
        .id
    }
    const more = { ...rule('Zorbulon 11.'), replaces: id }
    expect(await code(t.proposals.propose(more, 'silas'))).toBe('daily_limit')
    await expect(t.proposals.propose(more, 'silas')).rejects.toThrow(
      "That is today's limit. 10 revisions",
    )
    // The owner's own edits don't count.
    expect(await code(t.proposals.edit(id, { title: 'Zorbulon, edited' }, 'hub'))).toBe('ok')
    const [last] = await t.proposals.pending()
    clock = new Date('2026-03-28T00:00:00.000Z')
    const late = { ...rule('Zorbulon 12.'), replaces: last?.id ?? 0 }
    expect(await code(t.proposals.propose(late, 'silas'))).toBe('expired')
  })

  it('refuses a pending duplicate, an unknown kind, a bad payload and an unknown replaces', async () => {
    const t = await app()
    await t.proposals.propose(rule(), 'silas')
    expect(
      await code(t.proposals.propose(rule('  Say hello to   Zorbulon first. '), 'silas')),
    ).toBe('duplicate')
    expect(await code(t.proposals.propose({ ...rule(), kind: 'goal' }, 'silas'))).toBe(
      'invalid_proposal',
    )
    expect(await code(t.proposals.propose({ ...rule(), payload: { text: '' } }, 'silas'))).toBe(
      'invalid_proposal',
    )
    expect(await code(t.proposals.propose({ ...rule('Other.'), replaces: 999 }, 'silas'))).toBe(
      'unknown_proposal',
    )
    expect(t.db.orm.select().from(proposalsTable).all()).toHaveLength(1)
  })
})

describe('the start-up sweep (#148)', () => {
  it('turns an approved proposal with no outcome into failed', async () => {
    const t = await app()
    const p = await t.proposals.propose(rule(), 'silas')
    // As if core stopped right after the claim.
    t.proposals.store.claim(p.id, 'approved', clock.toISOString(), 'hub')
    expect(await t.proposals.sweep()).toBe(1)
    const after = await t.proposals.get(p.id)
    expect(after).toMatchObject({
      state: 'failed',
      reason: SWEPT,
    })
    expect(await events(t, p.id)).toEqual(['created', 'approved', 'apply-failed'])
    expect(await t.proposals.sweep()).toBe(0)
  })

  it('leaves a settled approval alone, even once its events are trimmed', async () => {
    const t = await app()
    const p = await t.proposals.propose(rule(), 'silas')
    await t.proposals.approve(p.id, 'hub')
    clock = new Date('2027-06-01T00:00:00.000Z')
    expect(await t.proposals.trim()).toBe(3)
    expect(await t.proposals.sweep()).toBe(0)
    expect((await t.proposals.get(p.id))?.state).toBe('approved')
  })
})

describe('the change line (#148)', () => {
  it('says a rule’s text, and an automation’s title, trigger and calls, in words (#812)', () => {
    expect(changeLine('rule', { text: 'Zorbulon first.' })).toBe('Zorbulon first.')
    const label = (action: string) => (action === 'zorbulon.glow' ? 'Light a lamp' : undefined)
    expect(
      changeLine(
        'automation',
        {
          title: 'Hall light',
          slug: 'hallLight',
          spec: {
            trigger: { sun: 'sunset', offsetMinutes: -15 },
            conditions: [
              { days: ['mon'] },
              { latest: 'zorbulon.updated', path: 'lampsOn', op: 'eq', value: 0 },
            ],
            actions: [
              { call: 'zorbulon.glow', input: { lamp: 'hall), x.y (', level: { param: 'level' } } },
              { call: 'zorbulon.dimAll', input: { fadeSeconds: 3 } },
              { alert: { text: 'Hi' } },
            ],
            params: { level: { type: 'number', label: 'Level', default: 40 } },
            cooldownSeconds: 60,
            maxRunsPerHour: 12,
          },
        },
        label,
      ),
    ).toBe(
      'Hall light: When 15 min before sunset, if on mon and lamps on in the latest "zorbulon updated" is 0: light a lamp (lamp "hall), x.y (", level 40), zorbulon dim all (fade seconds 3), an alert "Hi"',
    )
    expect(changeLine('may', { action: 'zorbulon.glow', from: 'ask', to: 'auto' }, label)).toBe(
      'Light a lamp: ask → auto',
    )
  })
})
