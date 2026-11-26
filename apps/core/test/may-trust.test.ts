// After repeated approvals, Silas asks to do it without asking (#515): the owner's Run and Cancel
// on held calls are counted per action; five Runs in a row with no Cancel in 30 days file one
// `may` proposal from core; only Approve makes the action `auto`, and the never-list holds at the
// offer and in the applier. A fake clock, the fake Telegram client and a synthetic portal only.
import {
  defineAction,
  defineManifest,
  definePlugin,
  implement,
  SDK_API_VERSION,
  type ActionRisk,
} from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { MayTrust, neverReason, trustText, type TrustChecks } from '../src/coach/trust.ts'
import { HELD_KIND, heldPayload, registerHeld } from '../src/confirm/held.ts'
import { ConfirmService } from '../src/confirm/service.ts'
import { mayAnswers, proposals as proposalsTable } from '../src/db/schema/core.ts'
import { mayKind } from '../src/proposals/appliers.ts'
import { silentLogger, testApp } from './helpers.ts'

const CHAT = 4242
const DAY = 86_400_000

const write = (name: string, extra: { risk?: ActionRisk; automatable?: boolean } = {}) =>
  implement(
    defineAction({
      name,
      label: `Do ${name.slice(9)}`,
      description: 'Changes a synthetic lamp.',
      input: z.object({ lamp: z.string() }),
      output: z.object({ ok: z.boolean() }),
      mutates: true,
      ...extra,
    }),
    () => ({ ok: true }),
  )

const zorbulon = definePlugin({
  manifest: defineManifest({
    id: 'zorbulon',
    name: 'Example Portal',
    version: '0.0.0',
    description: 'A synthetic portal.',
    apiVersion: SDK_API_VERSION,
    master: { may: { 'zorbulon.flick': 'never' } },
  }),
  actions: [
    write('zorbulon.glow'),
    write('zorbulon.wipeLamp', { risk: 'delete' }),
    write('zorbulon.signIn', { automatable: false }),
    write('zorbulon.flick'),
    write('zorbulon.dim'),
  ],
})

async function setup() {
  const clock = { ms: Date.UTC(2030, 0, 1, 9) }
  const now = () => new Date(clock.ms)
  const t = await testApp({ plugins: [zorbulon], now })
  const log = silentLogger()
  const checks: TrustChecks = {
    action: (name) => t.host.action(name),
    plugin: (id) => (id === 'zorbulon' ? zorbulon : undefined),
    values: (id) => t.masters.values(id),
    may: (name) => t.assistant.may(name),
  }
  t.proposals.register('may', mayKind({ checks, masters: t.masters }))
  const newTrust = () =>
    new MayTrust({ db: t.db, log, checks, now, propose: (i) => t.proposals.propose(i, 'core') })
  const trust = newTrust()
  const confirms = new ConfirmService({ db: t.db, client: t.fakeTelegram, log, now })
  registerHeld(confirms, { host: t.host, may: (a) => t.assistant.may(a), log, trust })
  /** One held question with these calls, answered with this button. */
  const answer = async (actions: string[], button: 'run' | 'cancel') => {
    const calls = actions.map((action) => ({
      tool: action.replace('.', '_'),
      action,
      label: action,
      input: { lamp: 'Zorbulon' },
    }))
    const { id } = await confirms.question(HELD_KIND, heldPayload(calls))
    await confirms.press(CHAT, undefined, `wc:${String(id)}:${button}`, AbortSignal.timeout(5000))
    clock.ms += 60_000
  }
  const mays = () =>
    t.db.orm
      .select()
      .from(proposalsTable)
      .all()
      .filter((p) => p.kind === 'may')
  return { t, clock, trust, newTrust, checks, answer, mays }
}

describe('after repeated approvals (#515)', () => {
  it('files one may proposal after five Runs in a row; four, or a Cancel, files none', async () => {
    const { answer, mays, t } = await setup()
    // One Run of three held calls of one action counts once.
    await answer(['zorbulon.glow', 'zorbulon.glow', 'zorbulon.glow'], 'run')
    for (let i = 0; i < 3; i++) await answer(['zorbulon.glow'], 'run')
    expect(mays()).toEqual([])
    await answer(['zorbulon.glow'], 'run')
    expect(
      mays().map((p) => [p.from, p.portal, p.state, JSON.parse(p.payload) as unknown]),
    ).toEqual([
      ['core', 'zorbulon', 'pending', { action: 'zorbulon.glow', from: 'ask', to: 'auto' }],
    ])
    // It says what `auto` changes past Silas's own asking, and what stays (#1198).
    expect(mays()[0]).toMatchObject({
      title: 'Let Example Portal do Do glow without asking, also in automations and nudges',
      why:
        'You approved it the last 5 times and declined none in 30 days. Automations and nudges ' +
        'may then do it too. Run buttons for late or forwarded messages stay.',
    })
    // A title too long for that keeps the short form, within 120 characters.
    const long = trustText('Zorbulon Example Portal', 'z'.repeat(60))
    expect(long.title).toBe(`Let Zorbulon Example Portal do ${'z'.repeat(60)} without asking`)
    expect(long.title.length).toBeLessThanOrEqual(120)

    // dim: four Runs, a Cancel, then five more within 30 days: none.
    for (let i = 0; i < 4; i++) await answer(['zorbulon.dim'], 'run')
    await answer(['zorbulon.dim'], 'cancel')
    for (let i = 0; i < 5; i++) await answer(['zorbulon.dim'], 'run')
    expect(mays()).toHaveLength(1)
    // The table holds the action, the answer and the time: no input, label or chat.
    const rows = t.db.orm.select().from(mayAnswers).all()
    expect(Object.keys(rows[0] ?? {}).sort()).toEqual(['action', 'answer', 'at', 'id'])
    expect(rows.filter((r) => r.action === 'zorbulon.glow').map((r) => r.answer)).toEqual([
      'ok',
      'ok',
      'ok',
      'ok',
      'ok',
      'offered',
    ])
  })

  it('offers once per action in 30 days, across a restart, and prunes rows past 30 days', async () => {
    const { answer, mays, clock, newTrust, t } = await setup()
    for (let i = 0; i < 5; i++) await answer(['zorbulon.glow'], 'run')
    const first = mays()[0]?.id ?? 0
    await t.proposals.reject(first, 'hub')
    // A new count (core restarted) still sees the offer: five more Runs file nothing.
    const restarted = newTrust()
    for (let i = 0; i < 5; i++) await restarted.answered(['zorbulon.glow'], 'ok')
    expect(mays()).toHaveLength(1)
    // 31 days on, the trim drops them all, and five Runs may offer again.
    clock.ms += 31 * DAY
    expect(await restarted.trim()).toBeGreaterThan(0)
    expect(t.db.orm.select().from(mayAnswers).all()).toEqual([])
    for (let i = 0; i < 5; i++) await answer(['zorbulon.glow'], 'run')
    expect(mays()).toHaveLength(2)
    // Decline changed nothing.
    expect(t.masters.values('zorbulon').may['zorbulon.glow']).toBeUndefined()
  })

  it('Approve sets the may to auto with its event; the applier re-checks the never-list', async () => {
    const { answer, mays, t } = await setup()
    for (let i = 0; i < 5; i++) await answer(['zorbulon.glow'], 'run')
    const id = mays()[0]?.id ?? 0
    expect((await t.proposals.approve(id, 'hub')).state).toBe('approved')
    expect(t.masters.values('zorbulon').may['zorbulon.glow']).toBe('auto')
    expect((await t.proposals.events(id)).map((e) => e.event)).toContain('approved')
    // A forged one for an action on the never-list fails and changes nothing.
    for (const action of ['zorbulon.wipeLamp', 'zorbulon.signIn', 'zorbulon.flick', 'core.x']) {
      const payload = { action, from: 'ask', to: 'auto' }
      const p = await t.proposals.propose(
        { kind: 'may', from: 'core', title: 'Forged', why: 'Forged.', payload },
        'core',
      )
      expect((await t.proposals.approve(p.id, 'hub')).state).toBe('failed')
      expect(t.masters.values('zorbulon').may[action]).toBeUndefined()
    }
    // And one approved after the owner set the action to never.
    await t.masters.update(zorbulon, { may: { 'zorbulon.dim': 'never' } })
    const late = await t.proposals.propose(
      {
        kind: 'may',
        from: 'core',
        title: 'Late',
        why: 'Late.',
        payload: { action: 'zorbulon.dim', from: 'ask', to: 'auto' },
      },
      'core',
    )
    expect((await t.proposals.approve(late.id, 'hub')).state).toBe('failed')
    expect(t.masters.values('zorbulon').may['zorbulon.dim']).toBe('never')
  })

  it('takes a may proposal only from core: never from Silas or a portal', async () => {
    const { t } = await setup()
    const payload = { action: 'zorbulon.glow', from: 'ask', to: 'auto' }
    for (const from of ['silas', 'portal:zorbulon']) {
      await expect(
        t.proposals.propose({ kind: 'may', from, title: 'T', why: 'W.', payload }, 'silas'),
      ).rejects.toMatchObject({ code: 'invalid_proposal' })
    }
    const out = await t.host.call('assistant.propose', {
      kind: 'may',
      title: 'Let it',
      why: 'Asked.',
      payload: JSON.stringify(payload),
    })
    // Its kinds don't name it, and core would refuse it from Silas anyway.
    expect(out).toMatchObject({ ok: false })
  })

  it('never offers a risky, credential, shipped-never, owner-never or core action', async () => {
    const { checks, t, answer, mays } = await setup()
    await t.masters.update(zorbulon, { may: { 'zorbulon.dim': 'never' } })
    const reasons = await Promise.all(
      [
        'zorbulon.wipeLamp',
        'zorbulon.signIn',
        'zorbulon.flick',
        'zorbulon.dim',
        'assistant.rules',
        'zorbulon.gone',
      ].map((a) => neverReason(checks, a)),
    )
    expect(reasons.every((r) => r !== null)).toBe(true)
    expect(await neverReason(checks, 'zorbulon.glow')).toBeNull()
    for (const a of ['zorbulon.wipeLamp', 'zorbulon.signIn']) {
      for (let i = 0; i < 5; i++) await answer([a], 'run')
    }
    expect(mays()).toEqual([])
  })
})
