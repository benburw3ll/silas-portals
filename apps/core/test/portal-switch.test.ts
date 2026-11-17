// Portals switch on and off per home (#201): an off portal runs nothing and answers plainly, its
// data stays for when it's back, a devOnly one is switched on for one home only, an offByDefault
// one is off until switched on (dev homes too), and a switch made while core runs restarts it.
// Temp homes, the fake AI and a fake Telegram client only.
import { definePlugin, defineManifest, SDK_API_VERSION, type PluginDef } from '@silas/sdk'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startCore, type RunningCore } from '../src/core.ts'
import { openDatabase } from '../src/db/client.ts'
import { listPlugins, switchPlugins } from '../src/ops/plugins.ts'
import { resolvePaths } from '../src/paths.ts'
import { portalStates } from '../src/plugins/switches.ts'
import type { TgUpdate } from '../src/telegram/client.ts'
import { FakeTelegramClient } from '../src/telegram/fake-client.ts'
import { TelegramStore } from '../src/telegram/store.ts'
import { examplePlugin, randomToken, tempHome, testApp, testConfig } from './helpers.ts'

const CHAT = 4242
/** The example portal, as one that isn't devOnly: on until the owner switches it off. */
const regular: PluginDef = {
  ...examplePlugin,
  manifest: { ...examplePlugin.manifest, devOnly: false },
}

let next = 1
const text = (t: string): TgUpdate => ({
  update_id: next++,
  message: { message_id: next, chat: { id: CHAT, type: 'private' }, text: t },
})
const press = (data: string): TgUpdate => ({
  update_id: next++,
  callback_query: {
    id: `cb${String(next)}`,
    data,
    message: { message_id: 1, chat: { id: CHAT, type: 'private' } },
  },
})

async function until(ok: () => boolean, ms = 5_000): Promise<void> {
  const deadline = Date.now() + ms
  while (!ok()) {
    if (Date.now() > deadline) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 10))
  }
}

let homes: { home: string; cleanup: () => Promise<void> }[] = []
let running: RunningCore[] = []
beforeEach(() => {
  homes = []
  running = []
})
afterEach(async () => {
  for (const core of running) await core.stop('test done')
  for (const h of homes) await h.cleanup()
})

async function home(): Promise<string> {
  const h = await tempHome()
  homes.push(h)
  return h.home
}

async function start(
  dir: string,
  plugins: readonly PluginDef[],
  extra: Parameters<typeof startCore>[1] = {},
): Promise<{ core: RunningCore; telegram: FakeTelegramClient; admin: string }> {
  const telegram = new FakeTelegramClient()
  const admin = randomToken()
  const core = await startCore(testConfig(dir, { bootstrapToken: admin }), {
    stdout: false,
    plugins,
    telegramClient: telegram,
    ...extra,
  })
  running.push(core)
  return { core, telegram, admin }
}

async function stop(core: RunningCore): Promise<void> {
  await core.stop('switch')
  running = running.filter((c) => c !== core)
}

describe('portal switches', () => {
  it('an off portal contributes nothing at run time, and on again brings it back with its data', async () => {
    const dir = await home()
    // A first start makes the database; then Telegram is on with the owner's chat.
    await stop((await start(dir, [regular])).core)
    const db = openDatabase(resolvePaths(dir).db)
    await new TelegramStore(db).update({ mode: 'on', chatId: CHAT })
    db.close()

    // On: it keeps a note and sends an alert, as any portal does.
    const on = await start(dir, [regular])
    expect(await on.core.plugins.call('example.addNote', { text: 'kept' })).toMatchObject({
      ok: true,
    })
    expect(await on.core.plugins.call('example.nudge', { key: 'k1' })).toEqual({
      ok: true,
      output: { status: 'sent' },
    })
    const [alertRow] = on.core.db.sqlite.prepare('SELECT id FROM alerts').all() as { id: number }[]
    await on.core.switches.set('example', false)
    await stop(on.core)

    // Off: nothing of it runs or is offered, and whoever reaches it is told plainly.
    const off = await start(dir, [regular])
    const { core } = off
    expect(core.plugins.registry.plugins).toEqual([])
    expect(core.plugins.actions().some((a) => a.contract.name.startsWith('example.'))).toBe(false)
    expect((await core.scheduler.list()).map((j) => j.name)).not.toContain('example.heartbeat')
    const prompt = core.assistant.prompt()
    expect(prompt.tools.some((t) => t.name.startsWith('example_'))).toBe(false)
    expect(prompt.system).not.toContain('Example')
    expect(core.alerts.def('example.reminder')).toBeUndefined()
    expect(await core.plugins.call('example.notes', {})).toMatchObject({
      ok: false,
      status: 409,
      error: 'portal_off',
      message: expect.stringContaining('Example portal is off') as unknown,
    })
    const get = async (path: string) =>
      (await fetch(`http://127.0.0.1:${String(core.port)}${path}`, {
        headers: { authorization: `Bearer ${off.admin}` },
      }).then((r) => r.json())) as Record<string, unknown>
    // No widget window: the shell opens one per plugin listed here.
    expect(await get('/v1/plugins')).toEqual({ plugins: [] })
    expect(await get('/v1/plugins/switches')).toMatchObject({
      plugins: [{ id: 'example', on: false, running: false }],
      restarting: false,
    })
    const res = await fetch(`http://127.0.0.1:${String(core.port)}/v1/actions/example.notes`, {
      method: 'POST',
      headers: { authorization: `Bearer ${off.admin}` },
    })
    expect(res.status).toBe(409)
    // Its command, its button and its alert's button each get a plain answer.
    off.telegram.push(text('/echo hi'))
    off.telegram.push(press('wb:/echo ping'))
    off.telegram.push(press(`wa:${String(alertRow?.id)}:done`))
    await until(() => off.telegram.sent.length >= 3)
    expect(off.telegram.sent.map((m) => m.text)).toEqual([
      expect.stringContaining('Example portal is off'),
      expect.stringContaining('Example portal is off'),
      expect.stringContaining('Example portal is off'),
    ])
    // Its data is all still there.
    expect(core.db.sqlite.prepare('SELECT text FROM example_notes').all()).toEqual([
      { text: 'kept' },
    ])
    await core.switches.set('example', true)
    await stop(core)

    const back = await start(dir, [regular])
    expect(await back.core.plugins.call('example.notes', {})).toMatchObject({
      ok: true,
      output: { notes: [{ text: 'kept' }] },
    })
    expect((await back.core.scheduler.list()).map((j) => j.name)).toContain('example.heartbeat')
  })

  it('lists an off portal under `off` for the scene with only its id, name and glyph (#617)', async () => {
    const dir = await home()
    await stop((await start(dir, [regular])).core)
    // Invented portals with no tables: one off by the owner's choice, one devOnly (off, unlisted).
    const portal = (id: string, name: string, devOnly: boolean): PluginDef =>
      definePlugin({
        manifest: defineManifest({
          id,
          name,
          version: '0.1.0',
          description: 'Not for the scene.',
          apiVersion: SDK_API_VERSION,
          devOnly,
          experimental: 'Not for the scene either.',
          scene: { glyph: 'lamp' },
        }),
        status: () => ({ state: 'ready' }),
      })
    const zorbulon = portal('zorbulon', 'Zorbulon', false)
    const plugins = [regular, zorbulon, portal('quuxdev', 'Quux Dev', true)]
    await switchPlugins(testConfig(dir), ['zorbulon'], false, plugins)
    const { core } = await start(dir, plugins, {
      widgets: new Set(['example', 'zorbulon', 'quuxdev']),
    })
    const get = async (scopes: string[]) => {
      const { token } = await core.tokens.create(scopes.join(' '), scopes)
      const res = await fetch(`http://127.0.0.1:${String(core.port)}/v1/plugins`, {
        headers: { authorization: `Bearer ${token}` },
      })
      return (await res.json()) as { plugins: { id: string }[]; off?: unknown }
    }
    const scene = await get(['scene'])
    expect(scene.off).toEqual([{ id: 'zorbulon', name: 'Zorbulon', glyph: 'lamp' }])
    expect(scene.plugins.map((p) => p.id)).toEqual(['example'])
    // A portal's own token, and an admin's, read nothing new.
    expect(await get(['plugin:example'])).not.toHaveProperty('off')
    expect(await get(['admin'])).not.toHaveProperty('off')
    // The hub's tiles (#614): every portal's glyph on its switch, on or off; no scene, generic.
    const { token } = await core.tokens.create('admin', ['admin'])
    const res = await fetch(`http://127.0.0.1:${String(core.port)}/v1/plugins/switches`, {
      headers: { authorization: `Bearer ${token}` },
    })
    expect(((await res.json()) as { plugins: unknown[] }).plugins).toMatchObject([
      { id: 'example', glyph: 'generic', on: true },
      { id: 'zorbulon', glyph: 'lamp', on: false },
      { id: 'quuxdev', glyph: 'lamp', on: false },
    ])
    // Switched off but still running (core restarts soon): listed as on, not twice.
    await core.switches.set('example', false)
    expect((await get(['scene'])).off).toEqual([
      { id: 'zorbulon', name: 'Zorbulon', glyph: 'lamp' },
    ])
  })

  it('a devOnly portal is off until switched on for one home, and only that one', async () => {
    const [a, b] = [await home(), await home()]
    const first = await start(a, [examplePlugin])
    expect(first.core.plugins.registry.plugins).toEqual([])
    expect(await first.core.switches.list()).toMatchObject([
      { id: 'example', devOnly: true, on: false, chosen: null },
    ])
    await stop(first.core)
    // The command line switches it, with no core running.
    expect(await switchPlugins(testConfig(a), ['example'], true, [examplePlugin])).toMatchObject([
      { on: true },
    ])

    const onInA = await start(a, [examplePlugin])
    expect(onInA.core.plugins.registry.plugins.map((p) => p.manifest.id)).toEqual(['example'])
    // Its migrations ran at this start, so its table is there.
    expect(await onInA.core.plugins.call('example.addNote', { text: 'late' })).toMatchObject({
      ok: true,
    })
    expect(await onInA.core.plugins.call('example.notes', {})).toMatchObject({
      ok: true,
      output: { notes: [{ text: 'late' }] },
    })
    const inB = await start(b, [examplePlugin])
    expect(inB.core.plugins.registry.plugins).toEqual([])
  })

  it('an offByDefault portal is off until switched on, with and without SILAS_DEV_PLUGINS', () => {
    const quiet: PluginDef = {
      ...examplePlugin,
      manifest: { ...examplePlugin.manifest, devOnly: false, offByDefault: true },
    }
    for (const devPlugins of [false, true]) {
      expect(portalStates([quiet], new Map(), devPlugins)).toMatchObject([
        { id: 'example', on: false, chosen: null },
      ])
      expect(portalStates([quiet], new Map([['example', true]]), devPlugins)).toMatchObject([
        { id: 'example', on: true, chosen: true },
      ])
    }
    // devOnly's own dev rule is unchanged.
    expect(portalStates([examplePlugin], new Map(), true)).toMatchObject([{ on: true }])
  })

  it('a switch made while core runs restarts it once it settles, and switching back none', async () => {
    const dir = await home()
    const restarts: string[] = []
    const { core } = await start(dir, [regular], {
      switchWatch: { everyMs: 10, settleMs: 200 },
      onRestart: (reason) => restarts.push(reason),
    })
    await core.switches.set('example', false)
    await core.switches.set('example', true)
    await new Promise((r) => setTimeout(r, 400))
    expect(restarts).toEqual([])

    // The command line, beside a running core: it never needs core's home lock.
    await switchPlugins(testConfig(dir), ['example'], false, [regular])
    await until(() => restarts.length > 0)
    expect(restarts).toEqual(['portals switched'])
  })

  it("refuses core's own ids and unknown ones, from the command line and the hub", async () => {
    const dir = await home()
    await stop((await start(dir, [regular])).core)
    await expect(switchPlugins(testConfig(dir), ['assistant'], false, [regular])).rejects.toThrow(
      '"assistant" is part of core, so it is always on.',
    )
    // A typo switches none of the others.
    await expect(
      switchPlugins(testConfig(dir), ['example', 'nope'], false, [regular]),
    ).rejects.toThrow('No portal "nope". "cli plugins list" lists them.')
    expect(await listPlugins(testConfig(dir), [regular])).toMatchObject([{ on: true }])
    // A database a newer build migrated for it: switching on would stop core from starting.
    const db = openDatabase(resolvePaths(dir).db)
    db.sqlite
      .prepare("INSERT INTO _migrations VALUES ('example', '9999_newer', 'x', '2030-01-01')")
      .run()
    db.close()
    await expect(switchPlugins(testConfig(dir), ['example'], true, [regular])).rejects.toThrow(
      "The Example portal can't be switched on with this build: The database has migration example/9999_newer",
    )

    const t = await testApp()
    const put = (id: string, on: boolean) =>
      t.call('PATCH', `/v1/plugins/switches/${id}`, { token: t.admin, body: { on } })
    expect((await put('telegram', false)).status).toBe(409)
    expect((await put('nope', true)).status).toBe(404)
    const widget = await t.tokens.create('widget', ['plugin:example'])
    const denied = await t.call('GET', '/v1/plugins/switches', { token: widget.token })
    expect(denied.status).toBe(403)
    const res = await put('example', false)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      plugins: [{ id: 'example', on: false, running: true }],
      restarting: true,
    })
  })
})
