import { OwnerProfile, OwnerProfilePatch, type PluginContext } from '@widgetbutler/sdk'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Budget } from '../src/ai/budget.ts'
import { startCore } from '../src/core.ts'
import { openDatabase, type Db } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { settings } from '../src/db/schema/core.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import { EventBus } from '../src/events/bus.ts'
import { Scheduler } from '../src/jobs/scheduler.ts'
import { PluginHost } from '../src/plugins/host.ts'
import { PluginRegistry } from '../src/plugins/registry.ts'
import { importProfile } from '../src/profile/import.ts'
import { ProfileStore } from '../src/profile/store.ts'
import { Scrubber } from '../src/secrets/scrubber.ts'
import { systemTimeZone } from '../src/time.ts'
import {
  examplePlugin,
  fakeAi,
  MemoryLedger,
  randomToken,
  silentLogger,
  tempHome,
  testApp,
  testConfig,
  testProfile,
} from './helpers.ts'

async function freshDb(): Promise<Db> {
  const db = openDatabase(':memory:')
  await migrate(db.sqlite, [CORE_MIGRATIONS])
  return db
}

describe('OwnerProfile schemas', () => {
  it('canonicalises time zones and refuses unknown ones', () => {
    expect(OwnerProfilePatch.parse({ timeZone: ' utc ' })).toEqual({ timeZone: 'UTC' })
    expect(OwnerProfilePatch.parse({ timeZone: 'asia/tokyo' })).toEqual({ timeZone: 'Asia/Tokyo' })
    const bad = OwnerProfilePatch.safeParse({ timeZone: 'Mars/Olympus_Mons' })
    expect(bad.error?.issues[0]?.message).toMatch(/IANA time zone/)
  })

  it('refuses unknown fields, so a typo is not silently dropped', () => {
    expect(OwnerProfilePatch.safeParse({ timezone: 'UTC' }).success).toBe(false)
    expect(OwnerProfilePatch.safeParse({ units: { weight: 'lb', speed: 'mph' } }).success).toBe(
      false,
    )
    expect(OwnerProfilePatch.parse({ units: { weight: 'lb' } })).toEqual({
      units: { weight: 'lb' },
    })
  })

  it('trims text and limits its length', () => {
    expect(OwnerProfilePatch.parse({ name: '  Sam  ' })).toEqual({ name: 'Sam' })
    expect(OwnerProfile.shape.aboutMe.safeParse('x'.repeat(4001)).success).toBe(false)
  })
})

describe('ProfileStore', () => {
  it('uses neutral defaults, with the machine’s time zone, until saved', async () => {
    const store = await ProfileStore.open(await freshDb(), silentLogger())
    expect(store.updatedAt).toBeNull()
    expect(store.get()).toEqual({
      name: '',
      timeZone: systemTimeZone(),
      units: { weight: 'kg', length: 'cm', temperature: 'c' },
      aboutMe: '',
      exportFolders: null,
    })
  })

  it('merges a patch, units one at a time, and keeps it across a restart', async () => {
    const db = await freshDb()
    const store = await ProfileStore.open(db, silentLogger())
    await store.update({ name: 'Sam', timeZone: 'UTC' }, new Date('2026-11-02T12:00:00Z'))
    await store.update({ units: { weight: 'lb' } })
    const again = await ProfileStore.open(db, silentLogger())
    expect(again.get()).toEqual({
      name: 'Sam',
      timeZone: 'UTC',
      units: { weight: 'lb', length: 'cm', temperature: 'c' },
      aboutMe: '',
      exportFolders: null,
    })
    expect(again.updatedAt).not.toBeNull()
  })

  it('reads a profile saved before it had export folders, and sets and clears them', async () => {
    const db = await freshDb()
    await db.orm.insert(settings).values({
      owner: 'core',
      key: 'profile',
      value: {
        name: 'Sam',
        timeZone: 'UTC',
        units: { weight: 'kg', length: 'cm', temperature: 'c' },
        aboutMe: '',
      },
      updatedAt: '2026-11-02T12:00:00.000Z',
    })
    const home = ['X:\\Home\\exports']
    const store = await ProfileStore.open(db, silentLogger(), { defaultExports: () => home })
    expect(store.get()).toMatchObject({ name: 'Sam', exportFolders: null })
    expect(store.exportFolders()).toEqual(home)
    await store.update({ exportFolders: ['D:\\Exports', '\\\\nas\\share'] })
    expect(store.exportFolders()).toEqual(['D:\\Exports', '\\\\nas\\share'])
    await store.update({ exportFolders: null })
    expect(store.exportFolders()).toEqual(home)
    // Without a default (cli commands, tests), nothing is exported anywhere.
    expect((await ProfileStore.open(db, silentLogger())).exportFolders()).toEqual([])
  })

  it('checks export folders', () => {
    const ok = (folders: unknown) => OwnerProfilePatch.safeParse({ exportFolders: folders }).success
    expect(ok(['C:\\Data', '/srv/data', '\\\\nas\\x'])).toBe(true)
    expect(ok(null)).toBe(true)
    expect(ok(['relative\\dir'])).toBe(false)
    expect(ok(['C:\\Data\\..\\Windows'])).toBe(false)
    expect(ok([])).toBe(false)
    expect(ok(['C:\\a', 'C:\\b', 'C:\\c', 'C:\\d', 'C:\\e'])).toBe(false)
  })

  it('falls back to the defaults if the stored row is broken', async () => {
    const db = await freshDb()
    await db.orm.insert(settings).values({
      owner: 'core',
      key: 'profile',
      value: { name: 7 },
      updatedAt: '2026-11-02T12:00:00.000Z',
    })
    const store = await ProfileStore.open(db, silentLogger())
    expect([store.updatedAt, store.get().name]).toEqual([null, ''])
  })
})

describe('importProfile', () => {
  async function legacyWith(content: string | null) {
    const { home, cleanup } = await tempHome()
    if (content !== null) await writeFile(join(home, 'profile.local.json'), content)
    const store = await ProfileStore.open(await freshDb(), silentLogger())
    return { root: home, store, cleanup }
  }

  it('seeds an unsaved profile from profile.local.json, byte order mark and all', async () => {
    const json = JSON.stringify({ name: 'Sam', timeZone: 'Asia/Tokyo', aboutMe: 'Runs.' })
    const { root, store, cleanup } = await legacyWith(String.fromCharCode(0xfeff) + json)
    expect(await importProfile(store, root, silentLogger())).toBe('imported')
    expect(store.get()).toMatchObject({ name: 'Sam', timeZone: 'Asia/Tokyo', aboutMe: 'Runs.' })
    // Once saved, the database wins: the file is never read again.
    await store.update({ name: 'Sam R' })
    expect(await importProfile(store, root, silentLogger())).toBe('already-saved')
    expect(store.get().name).toBe('Sam R')
    await cleanup()
  })

  it('leaves the defaults when the file is missing or invalid', async () => {
    for (const [content, result] of [
      [null, 'missing'],
      ['{"name":', 'invalid'],
      ['{"timeZone":"Nowhere/At_All"}', 'invalid'],
    ] as const) {
      const { root, store, cleanup } = await legacyWith(content)
      expect(await importProfile(store, root, silentLogger())).toBe(result)
      expect(store.updatedAt).toBeNull()
      await cleanup()
    }
  })
})

describe('/v1/profile', () => {
  it('shows widgets the name, time zone and units, and admins the about-me text too', async () => {
    const t = await testApp()
    await t.profile.update({ name: 'Sam', aboutMe: 'Likes tea.' })
    const widget = (await t.tokens.create('widget:example', ['plugin:example'])).token

    const forWidget = (await (await t.call('GET', '/v1/profile', { token: widget })).json()) as {
      profile: Record<string, unknown>
    }
    expect(forWidget.profile).toEqual({
      name: 'Sam',
      timeZone: 'UTC',
      units: { weight: 'kg', length: 'cm', temperature: 'c' },
    })
    const forAdmin = (await (await t.call('GET', '/v1/profile', { token: t.admin })).json()) as {
      profile: Record<string, unknown>
      updatedAt: string
    }
    expect(forAdmin.profile.aboutMe).toBe('Likes tea.')
    expect(typeof forAdmin.updatedAt).toBe('string')
  })

  it('lets only admins change it, and checks the change', async () => {
    const t = await testApp()
    const widget = (await t.tokens.create('widget:example', ['plugin:example'])).token
    const patch = (body: unknown, token = t.admin) =>
      t.call('PATCH', '/v1/profile', { token, body })

    expect((await patch({ name: 'Sam' }, widget)).status).toBe(403)
    const bad = await patch({ timeZone: 'Atlantis/Lost' })
    expect(bad.status).toBe(400)
    expect(await bad.json()).toMatchObject({ error: 'invalid_input' })
    const notJson = await t.call('PATCH', '/v1/profile', {
      token: t.admin,
      headers: { 'content-type': 'application/json' },
    })
    expect(notJson.status).toBe(400)

    const ok = await patch({ timeZone: 'Asia/Tokyo', units: { temperature: 'f' } })
    expect(ok.status).toBe(200)
    expect(await ok.json()).toMatchObject({
      profile: { timeZone: 'Asia/Tokyo', units: { weight: 'kg', temperature: 'f' } },
    })
    expect(t.profile.timeZone()).toBe('Asia/Tokyo')
  })
})

describe('changing the time zone', () => {
  const NOW = new Date('2026-11-02T16:00:00Z')

  it('moves job times at once', async () => {
    const db = await freshDb()
    const profile = await ProfileStore.open(db, silentLogger())
    await profile.update({ timeZone: 'UTC' })
    const scheduler = new Scheduler({
      db,
      log: silentLogger(),
      scrubber: new Scrubber(),
      now: () => NOW,
      timeZone: () => profile.timeZone(),
    })
    await scheduler.add({
      name: 'test.midnight',
      description: 'x',
      schedule: '0 0 * * *',
      catchUp: true,
      timeoutMs: 1000,
      run: () => Promise.resolve(),
    })
    const next = async () => (await scheduler.list())[0]?.nextRunAt
    expect(await next()).toBe('2026-11-03T00:00:00.000Z')
    await profile.update({ timeZone: 'Asia/Tokyo' })
    expect(await next()).toBe('2026-11-03T15:00:00.000Z')
  })

  it('moves the day the daily AI cap counts', async () => {
    const profile = await ProfileStore.open(await freshDb(), silentLogger())
    await profile.update({ timeZone: 'UTC' })
    const ledger = new MemoryLedger()
    // 14:00 UTC on 2 November, which is 23:00 that day in Tokyo.
    await ledger.record({
      at: new Date('2026-11-02T14:00:00Z'),
      source: 'core:a',
      model: 'claude-sonnet-5-5',
      usage: { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 },
      usd: 0.9,
      stop: 'end_turn',
      estimated: false,
    })
    const budget = new Budget({
      ledger,
      log: silentLogger(),
      timeZone: () => profile.timeZone(),
      now: () => NOW,
    })
    await expect(budget.reserve('core:b', 0.2)).rejects.toThrow(/daily AI cap/)
    // In Tokyo it is already 3 November, so that spend was yesterday's.
    await profile.update({ timeZone: 'Asia/Tokyo' })
    await budget.reserve('core:b', 0.2)
  })

  it('moves the day plugins file records under', async () => {
    const profile = await ProfileStore.open(await freshDb(), silentLogger())
    await profile.update({ timeZone: 'UTC', name: 'Sam', aboutMe: 'private' })
    const host = new PluginHost(new PluginRegistry([examplePlugin]), {
      bus: new EventBus(silentLogger()),
      log: silentLogger(),
      ai: fakeAi().ai,
      profile: () => profile.get(),
      now: () => NOW,
    })
    const ctx: PluginContext = host.context('example', new AbortController().signal)
    expect(ctx.dayOf()).toBe('2026-11-02')
    await profile.update({ timeZone: 'Asia/Tokyo' })
    expect(ctx.dayOf()).toBe('2026-11-03')
    expect(ctx.dayOf(new Date('2026-11-02T14:00:00Z'))).toBe('2026-11-02')
    // Plugins see who the owner is, but not the about-me text.
    expect(ctx.owner()).toEqual({
      name: 'Sam',
      timeZone: 'Asia/Tokyo',
      units: { weight: 'kg', length: 'cm', temperature: 'c' },
    })
  })
})

describe('aboutOwner', () => {
  const ask = { messages: [{ role: 'user' as const, content: 'Plan my day.' }], maxTokens: 100 }
  const signal = new AbortController().signal

  it('adds the owner’s profile to the system prompt only when asked', async () => {
    const { ai, fake } = fakeAi({ owner: () => testProfile() })
    await ai.ask('example', { ...ask, system: 'Be brief.', aboutOwner: true }, signal)
    await ai.ask('example', { ...ask, system: 'Be brief.' }, signal)
    expect(fake.requests.map((r) => r.system)).toEqual([
      'Be brief.\n\nThe person you are helping, from their profile:\n<owner_profile>\n' +
        'Name: Sam\nAbout them, in their own words: Likes short answers.\n</owner_profile>',
      'Be brief.',
    ])
  })

  it('adds nothing for an empty profile', async () => {
    const { ai, fake } = fakeAi({ owner: () => testProfile({ name: '', aboutMe: '' }) })
    await ai.ask('example', { ...ask, aboutOwner: true }, signal)
    expect(fake.requests[0]?.system).toBeUndefined()
  })
})

describe('the owner profile in a running core', () => {
  it('imports profile.local.json from the v0.1 checkout and schedules in its time zone', async () => {
    const { home, cleanup } = await tempHome()
    const legacy = join(home, 'legacy')
    await mkdir(legacy)
    await writeFile(
      join(legacy, 'profile.local.json'),
      JSON.stringify({ name: 'Sam', timeZone: 'Asia/Tokyo' }),
    )
    const token = randomToken()
    const core = await startCore(testConfig(home, { legacyRoot: legacy, bootstrapToken: token }), {
      stdout: false,
    })
    try {
      const headers = { authorization: `Bearer ${token}` }
      const base = `http://127.0.0.1:${String(core.port)}/v1`
      const { profile } = (await (await fetch(`${base}/profile`, { headers })).json()) as {
        profile: { name: string; timeZone: string }
      }
      expect(profile).toMatchObject({ name: 'Sam', timeZone: 'Asia/Tokyo' })
      const { jobs } = (await (await fetch(`${base}/jobs`, { headers })).json()) as {
        jobs: { name: string; nextRunAt: string }[]
      }
      // core.backup runs at 03:30 in the owner's zone: 18:30 UTC the day before, in Tokyo.
      expect(jobs.find((j) => j.name === 'core.backup')?.nextRunAt).toMatch(/T18:30:00\.000Z$/)
    } finally {
      await core.stop('test done')
      await cleanup()
    }
  })
})
