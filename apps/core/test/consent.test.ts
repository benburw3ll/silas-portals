// Consent by sensitivity class (#112), core's side: the grid and its defaults, the store, the
// admin route, and the two readers that asked a policy before it existed: memory (recall and
// Telegram's /memory, ADR-0076) and the daily lines. Synthetic portals, facts and lines only.
import { defineManifest, defineMaster, definePlugin, SDK_API_VERSION } from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import {
  CONSENT_CLASSES,
  CONSENT_DESTINATIONS,
  DEFAULT_GRID,
  gridAllows,
  readGrid,
} from '../src/consent/grid.ts'
import { ConsentError, ConsentStore } from '../src/consent/store.ts'
import { openDatabase } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import { recall } from '../src/memory/recall.ts'
import { TelegramDispatch } from '../src/telegram/dispatch.ts'
import { FakeTelegramClient } from '../src/telegram/fake-client.ts'
import { silentLogger, testApp } from './helpers.ts'

/** A made-up portal whose one table is health data, with a daily line. */
const vault = definePlugin({
  manifest: defineManifest({
    id: 'vault',
    name: 'Example Vault',
    version: '0.1.0',
    description: 'An invented portal.',
    apiVersion: SDK_API_VERSION,
    master: defineMaster({
      knows: {
        data: [
          {
            name: 'vault_blips',
            kind: 'table',
            about: 'Invented blip counts, one a day',
            granularity: 'day',
            class: 'health',
            readBy: [],
          },
        ],
      },
    }),
  }),
  knows: { dailyLine: () => 'Seven blips counted.' },
})

async function freshDb() {
  const db = openDatabase(':memory:')
  await migrate(db.sqlite, [CORE_MIGRATIONS])
  return db
}

describe('the consent grid (#112)', () => {
  it('starts as today: every class everywhere, finance on Telegram too; secret nowhere', () => {
    for (const c of CONSENT_CLASSES) {
      for (const d of CONSENT_DESTINATIONS) expect(DEFAULT_GRID[c][d]).toBe(true)
    }
    expect(CONSENT_CLASSES).not.toContain('secret')
    for (const to of [...CONSENT_DESTINATIONS, 'screen', 'mcp']) {
      expect(gridAllows(DEFAULT_GRID, 'secret', to)).toBe(false)
    }
    // The hub PC's screens are never limited; MCP is no destination, not even for general (#1493).
    expect(gridAllows(DEFAULT_GRID, 'health', 'screen')).toBe(true)
    expect(gridAllows(DEFAULT_GRID, 'general', 'mcp')).toBe(false)
    expect(gridAllows(DEFAULT_GRID, 'health', 'mcp')).toBe(false)
    expect(gridAllows(DEFAULT_GRID, 'zorbulon', 'ai')).toBe(false)
  })

  it('reads a stored grid cell by cell, a bad cell or a secret row falling back', () => {
    const grid = readGrid({
      health: { ai: false, telegram: 'no', exports: false },
      secret: { ai: true },
      finance: 'everything',
    })
    expect(grid.health).toEqual({ ai: false, telegram: true, exports: false })
    expect(grid.finance).toEqual(DEFAULT_GRID.finance)
    expect(gridAllows(grid, 'secret', 'ai')).toBe(false)
    expect(readGrid('nonsense')).toEqual(DEFAULT_GRID)
  })
})

describe('the consent store', () => {
  it('keeps a change, read again by a fresh open, and never allows secret', async () => {
    const db = await freshDb()
    const store = await ConsentStore.open(db)
    expect(await store.set('media', 'telegram', false)).toMatchObject({ before: true })
    expect(store.allows('media', 'telegram')).toBe(false)
    expect((await ConsentStore.open(db)).allows('media', 'telegram')).toBe(false)

    await expect(store.set('secret', 'ai', true)).rejects.toMatchObject({ code: 'secret' })
    await expect(store.set('zorbulon', 'ai', true)).rejects.toBeInstanceOf(ConsentError)
    await expect(store.set('health', 'carrier-pigeon', true)).rejects.toMatchObject({
      code: 'unknown_destination',
    })
    expect(store.allows('secret', 'ai')).toBe(false)
    expect((await ConsentStore.open(db)).grid()).not.toHaveProperty('secret')
  })
})

describe('/v1/consent', () => {
  it('answers the grid, and changes a cell for the admin only', async () => {
    const t = await testApp()
    const get = await t.call('GET', '/v1/consent', { token: t.admin })
    expect(get.status).toBe(200)
    const body = (await get.json()) as Record<string, unknown>
    expect(body).toEqual({
      classes: ['general', 'activity', 'health', 'finance', 'media'],
      destinations: ['ai', 'telegram', 'exports'],
      grid: DEFAULT_GRID,
      defaults: DEFAULT_GRID,
    })

    // Tightening needs no confirm.
    const off = await t.call('PATCH', '/v1/consent', {
      token: t.admin,
      body: { class: 'health', destination: 'ai', allowed: false },
    })
    expect(off.status).toBe(200)
    expect(((await off.json()) as { grid: typeof DEFAULT_GRID }).grid.health.ai).toBe(false)
    expect(t.consent.allows('health', 'ai')).toBe(false)

    // A non-admin token changes nothing.
    const narrow = (await t.tokens.create('example', ['plugin:example'])).token
    const sneaky = await t.call('PATCH', '/v1/consent', {
      token: narrow,
      body: { class: 'health', destination: 'ai', allowed: true, confirm: true },
    })
    expect(sneaky.status).toBe(403)
    expect(t.consent.allows('health', 'ai')).toBe(false)
  })

  it('asks for a confirm before loosening, and refuses secret and unknown cells', async () => {
    const t = await testApp()
    const patch = (body: unknown) => t.call('PATCH', '/v1/consent', { token: t.admin, body })
    expect(t.consent.allows('finance', 'telegram')).toBe(true)
    expect(
      (await patch({ class: 'finance', destination: 'telegram', allowed: false })).status,
    ).toBe(200)
    // A cell turned off stays off, past a fresh open of the store.
    expect((await ConsentStore.open(t.db)).allows('finance', 'telegram')).toBe(false)
    const unconfirmed = await patch({ class: 'finance', destination: 'telegram', allowed: true })
    expect(unconfirmed.status).toBe(409)
    expect(await unconfirmed.json()).toMatchObject({ error: 'confirm_needed' })
    expect(t.consent.allows('finance', 'telegram')).toBe(false)

    const confirmed = await patch({
      class: 'finance',
      destination: 'telegram',
      allowed: true,
      confirm: true,
    })
    expect(confirmed.status).toBe(200)
    expect(t.consent.allows('finance', 'telegram')).toBe(true)

    for (const body of [
      { class: 'secret', destination: 'ai', allowed: true, confirm: true },
      { class: 'zorbulon', destination: 'ai', allowed: false },
      { class: 'health', destination: 'mcp', allowed: true, confirm: true },
      { class: 'health', destination: 'ai', allowed: 'yes' },
    ]) {
      expect((await patch(body)).status).toBe(400)
    }
    expect(
      await (await patch({ class: 'secret', destination: 'ai', allowed: true })).json(),
    ).toMatchObject({ error: 'secret' })
    expect(t.consent.allows('secret', 'ai')).toBe(false)
  })
})

describe('memory by the real grid (ADR-0076 decision 6)', () => {
  it('neither recalls nor shows on /memory a fact in a blocked class', async () => {
    const t = await testApp()
    const kept = await t.memory.add({
      text: 'Zorbulon soup is on Sundays.',
      portal: 'general',
      source: 'owner',
    })
    await t.memory.add({
      text: 'Synthetic knee note.',
      portal: 'general',
      source: 'owner',
      sensitivity: 'health',
      pinned: true,
    })
    const recalled = async () =>
      (
        await recall(
          { portals: [], words: 'knee soup', budget: 500 },
          { store: t.memory, now: new Date(), timeZone: 'UTC' },
        )
      ).summary.ids
    // The defaults let health go to the AI, as before #112.
    expect(await recalled()).toHaveLength(2)

    await t.consent.store.set('health', 'ai', false)
    expect(await recalled()).toEqual([kept.id])

    await t.consent.store.set('health', 'telegram', false)
    const client = new FakeTelegramClient()
    const dispatch = new TelegramDispatch({
      client,
      assistant: t.assistant,
      log: silentLogger(),
      confirms: t.confirms,
      memory: { store: t.memory, portals: () => [] },
    })
    await dispatch.message(1001, '/memory', new AbortController().signal)
    const shown = client.sent.at(-1)?.text ?? ''
    expect(shown).toContain('Zorbulon soup')
    expect(shown).not.toContain('knee')
    expect(shown).toContain('1 more in the hub.')
  })
})

describe('daily lines by the grid', () => {
  it("leave out a line whose class, or whose portal's class, is kept from the AI", async () => {
    const t = await testApp({ plugins: [vault] })
    const day = t.daily.todayKey()
    const nudges = { line: '1 sent', class: 'health' }
    const plain = { line: 'Seven blips counted.', class: null }
    // The defaults: health may go, so core's health-classed nudges line now goes too.
    expect(t.daily.mayGoToAi('nudges', nudges)).toBe(true)
    expect((await t.daily.forTurn(['vault'], day)).today.get('vault')).toBe('Seven blips counted.')

    await t.consent.store.set('health', 'ai', false)
    expect(t.daily.mayGoToAi('nudges', nudges)).toBe(false)
    // An unclassed line takes its portal's classes (#106): the vault's are health.
    expect(t.daily.mayGoToAi('vault', plain)).toBe(false)
    expect((await t.daily.forTurn(['vault'], day)).today.has('vault')).toBe(false)
    // A portal with no catalog entries, and no class of its own, still goes.
    expect(t.daily.mayGoToAi('elsewhere', plain)).toBe(true)
  })
})
