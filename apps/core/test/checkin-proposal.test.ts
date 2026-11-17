// The quiet check's question (#513): the `checkin` kind's own buttons in the inbox, Telegram and
// the hub's route. Pause it switches every nudge and check-in of the portal's master off; Leave it
// changes nothing; Make it easier asks what would help, and the next message within 10 minutes
// reaches Silas with the portal's id. A choice outside the kind's buttons decides nothing.
// Synthetic portals and data only.
import {
  defineCommand,
  defineManifest,
  defineMaster,
  definePlugin,
  SDK_API_VERSION,
  type PluginDef,
} from '@silas/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CHECKIN_KIND } from '../src/coach/quiet.ts'
import type { SendMessage, TgUpdate } from '../src/telegram/client.ts'
import { testApp, type TestApp } from './helpers.ts'

const CHAT = 1001
const T0 = new Date('2030-03-20T12:00:00.000Z')
let clock = T0
const MIN = 60_000

const zorbulon: PluginDef = definePlugin({
  manifest: defineManifest({
    id: 'zorbulon',
    name: 'Example Portal',
    version: '0.0.0',
    description: 'A synthetic portal.',
    apiVersion: SDK_API_VERSION,
    master: defineMaster({
      nudges: [
        {
          name: 'zorbulon.nightly',
          title: 'Night check',
          checkIn: { label: 'Zorbed today?', command: 'zorb' },
        },
        {
          name: 'zorbulon.ping',
          title: 'Ping',
          description: 'A synthetic nudge.',
          text: 'Time to **zorb**.',
        },
      ],
      learns: { memory: false, outcomes: [], quiet: true },
    }),
  }),
  commands: [
    defineCommand({ command: 'zorb', description: 'Zorbs.', run: () => ({ text: 'ok' }) }),
  ],
  knows: { dailyLine: () => null, active: () => false },
})

let running: TestApp[] = []
afterEach(async () => {
  for (const t of running) await t.telegram.stop()
  running = []
  clock = T0
})

async function setup(telegram = false): Promise<TestApp> {
  const t = await testApp({ plugins: [zorbulon], now: () => clock })
  await t.masters.update(zorbulon, {
    nudges: { 'zorbulon.nightly': { on: true }, 'zorbulon.ping': { on: true } },
  })
  if (telegram) {
    await t.telegramStore.update({ mode: 'on', chatId: CHAT })
    await t.telegram.start()
    running.push(t)
    await vi.waitFor(() => {
      expect(t.telegram.caughtUp()).toBe(true)
    })
  }
  return t
}
const ask = (t: TestApp) =>
  t.proposals.propose(
    {
      kind: CHECKIN_KIND,
      portal: 'zorbulon',
      from: 'silas',
      title: 'You have not used Example Portal for 5 days',
      why: 'Used on 12 of the last 28 days, none of the last 5.',
      payload: { portal: 'zorbulon', usedDays: 12, quietDays: 5 },
    },
    'core',
  )
const switches = (t: TestApp) =>
  Object.fromEntries(Object.entries(t.masters.values('zorbulon').nudges).map(([k, v]) => [k, v.on]))
const events = async (t: TestApp, id: number) => (await t.proposals.events(id)).map((e) => e.event)

describe('the checkin kind', () => {
  it('Pause it switches every nudge and check-in of the master off, with an audit row', async () => {
    const t = await setup()
    const p = await ask(t)
    const after = await t.proposals.approve(p.id, 'hub', 'pause')
    expect(after.state).toBe('approved')
    expect(switches(t)).toEqual({ 'zorbulon.nightly': false, 'zorbulon.ping': false })
    expect(await events(t, p.id)).toContain('applied')
    expect(t.fakeAi.requests).toEqual([])
  })

  it('Leave it changes nothing, with an audit row', async () => {
    const t = await setup()
    const p = await ask(t)
    expect((await t.proposals.reject(p.id, 'hub')).state).toBe('rejected')
    expect(switches(t)).toEqual({ 'zorbulon.nightly': true, 'zorbulon.ping': true })
    expect(await events(t, p.id)).toContain('rejected')
  })

  it('refuses a choice that is not one of its approving buttons, or a choice to another kind', async () => {
    const t = await setup()
    const p = await ask(t)
    for (const choice of [undefined, 'leave', 'approve', 'zorb']) {
      await expect(t.proposals.approve(p.id, 'hub', choice)).rejects.toThrow(
        /not one of its buttons/,
      )
    }
    const rule = await t.proposals.propose(
      { kind: 'rule', from: 'silas', title: 'A rule', why: 'Asked.', payload: { text: 'Zorb.' } },
      'silas',
    )
    await expect(t.proposals.approve(rule.id, 'hub', 'pause')).rejects.toThrow(
      /not one of its buttons/,
    )
    expect((await t.proposals.get(p.id))?.state).toBe('pending')
    expect((await t.proposals.get(rule.id))?.state).toBe('pending')
    // A second press of an approving button finds it decided.
    await t.proposals.approve(p.id, 'hub', 'easier')
    await expect(t.proposals.approve(p.id, 'hub', 'pause')).rejects.toThrow(/already decided/)
    expect(switches(t)).toEqual({ 'zorbulon.nightly': true, 'zorbulon.ping': true })
  })

  it('only core files one, and it has no edit', async () => {
    const t = await setup()
    await expect(
      t.proposals.propose(
        {
          kind: CHECKIN_KIND,
          portal: 'zorbulon',
          from: 'silas',
          title: 'A question',
          why: 'Asked.',
          payload: { portal: 'zorbulon', usedDays: 12, quietDays: 5 },
        },
        'silas',
      ),
    ).rejects.toThrow(/only core files/)
    const p = await ask(t)
    await expect(t.proposals.edit(p.id, { title: 'Other' }, 'hub')).rejects.toThrow(/no edit/)
  })

  it("the hub's route lists its buttons and checks the choice", async () => {
    const t = await setup()
    const p = await ask(t)
    const listed = (await (await t.call('GET', '/v1/proposals', { token: t.admin })).json()) as {
      pending: { id: number; buttons?: { id: string }[] }[]
    }
    expect(listed.pending[0]?.buttons?.map((b) => b.id)).toEqual(['easier', 'pause', 'leave'])
    const approve = (body: unknown) =>
      t.call('POST', `/v1/proposals/${String(p.id)}/approve`, { token: t.admin, body })
    expect((await approve({ choice: 'zorb' })).status).toBe(400)
    expect((await approve({})).status).toBe(400)
    expect((await approve({ choice: 'pause' })).status).toBe(200)
    expect(switches(t)).toEqual({ 'zorbulon.nightly': false, 'zorbulon.ping': false })
  })
})

// Telegram, through the fake client.
let next = 7000
async function send(t: TestApp, u: Omit<TgUpdate, 'update_id'>): Promise<void> {
  const before = t.fakeTelegram.calls.filter((c) => c.method === 'getUpdates').length
  t.fakeTelegram.push({ update_id: next++, ...u })
  await vi.waitFor(() => {
    expect(t.fakeTelegram.calls.filter((c) => c.method === 'getUpdates').length).toBeGreaterThan(
      before,
    )
  })
  await t.telegram.idle()
}
const text = (t: TestApp, words: string) =>
  send(t, {
    message: {
      message_id: next,
      chat: { id: CHAT, type: 'private' },
      text: words,
      date: Math.floor(Date.now() / 1000),
    },
  })
const press = (t: TestApp, data: string, messageId: number) =>
  send(t, {
    callback_query: {
      id: `cb${String(next)}`,
      data,
      message: { message_id: messageId, chat: { id: CHAT, type: 'private' } },
    },
  })
const labels = (m: SendMessage | undefined) =>
  (
    m?.reply_markup as { inline_keyboard?: { text: string; callback_data: string }[][] } | undefined
  )?.inline_keyboard?.flat() ?? []
const button = (m: SendMessage | undefined, label: string): string => {
  const b = labels(m).find((x) => x.text === label)
  if (b === undefined) throw new Error(`no ${label} button`)
  return b.callback_data
}

describe('the checkin question in Telegram', () => {
  it('shows its three buttons; Make it easier asks, and the next message reaches Silas with the portal', async () => {
    const t = await setup(true)
    const p = await ask(t)
    const m = t.fakeTelegram.delivered[0]
    expect(labels(m).map((b) => b.text)).toEqual(['Make it easier', 'Pause it', 'Leave it'])
    const message = (await t.proposals.get(p.id))?.message ?? 0
    await press(t, button(m, 'Make it easier'), message)
    expect((await t.proposals.get(p.id))?.state).toBe('approved')
    const edited = t.fakeTelegram.calls.filter((c) => c.method === 'editMessage').at(-1)
    expect(edited?.body.text).toContain('What would make Example Portal easier?')
    clock = new Date(T0.getTime() + 9 * MIN)
    await text(t, 'Fewer steps.')
    const prompt = JSON.stringify(t.fakeAi.requests.at(-1)?.messages)
    expect(prompt).toContain('the portal \\"zorbulon\\" easier')
    expect(prompt).toContain('Fewer steps.')
    // Nothing of the proposal but the portal's id goes with it.
    expect(prompt).not.toContain('Used on 12')
    expect(prompt).not.toContain('Proposal #')
    expect(switches(t)).toEqual({ 'zorbulon.nightly': true, 'zorbulon.ping': true })
  })

  it('the window closes after 10 minutes; Pause it from Telegram switches them off', async () => {
    const t = await setup(true)
    const p = await ask(t)
    const m = t.fakeTelegram.delivered[0]
    await press(t, button(m, 'Make it easier'), (await t.proposals.get(p.id))?.message ?? 0)
    clock = new Date(T0.getTime() + 11 * MIN)
    await text(t, 'Fewer steps.')
    expect(JSON.stringify(t.fakeAi.requests.at(-1)?.messages)).not.toContain('zorbulon')

    clock = new Date(T0.getTime() + 31 * 24 * 60 * MIN)
    const q = await ask(t)
    const second = t.fakeTelegram.delivered.at(-1)
    await press(t, button(second, 'Pause it'), (await t.proposals.get(q.id))?.message ?? 0)
    expect((await t.proposals.get(q.id))?.state).toBe('approved')
    expect(switches(t)).toEqual({ 'zorbulon.nightly': false, 'zorbulon.ping': false })
  })

  it('Leave it from Telegram declines and changes nothing; Make it easier from the hub asks there', async () => {
    const t = await setup(true)
    const p = await ask(t)
    await press(
      t,
      button(t.fakeTelegram.delivered[0], 'Leave it'),
      (await t.proposals.get(p.id))?.message ?? 0,
    )
    expect((await t.proposals.get(p.id))?.state).toBe('rejected')
    expect(switches(t)).toEqual({ 'zorbulon.nightly': true, 'zorbulon.ping': true })

    clock = new Date(T0.getTime() + 31 * 24 * 60 * MIN)
    const q = await ask(t)
    await t.proposals.approve(q.id, 'hub', 'easier')
    const edited = t.fakeTelegram.calls.filter((c) => c.method === 'editMessage').at(-1)
    expect(edited?.body.text).toContain('What would make Example Portal easier?')
    await text(t, 'Fewer steps.')
    expect(JSON.stringify(t.fakeAi.requests.at(-1)?.messages)).toContain(
      'the portal \\"zorbulon\\" easier',
    )
  })
})
