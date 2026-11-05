// Plugin modes (ADR-0012): a plugin that replaces a v0.1 widget starts in shadow, where core
// refuses its changing actions and AI calls and runs only its shadow jobs; `cli plugins mode`
// cuts it over, which also hides the v0.1 actions it replaces and moves the assistant's area.
import {
  defineAction,
  defineJob,
  defineManifest,
  definePlugin,
  implement,
  SDK_API_VERSION,
  type PluginContext,
  type PluginDef,
} from '@widgetbutler/sdk'
import { testDb } from '@widgetbutler/sdk/testing/db'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { AssistantStore } from '../src/assistant/store.ts'
import { openDatabase } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import { EventBus } from '../src/events/bus.ts'
import weightPlugin from '../../../plugins/weight/server/index.ts'
import { carryToolSwitches, exportPlugin, listPlugins, setPluginMode } from '../src/ops/plugins.ts'
import { resolvePaths } from '../src/paths.ts'
import { PluginHost } from '../src/plugins/host.ts'
import { PluginModes, saveMode } from '../src/plugins/modes.ts'
import { PluginRegistry } from '../src/plugins/registry.ts'
import {
  examplePlugin,
  fakeAi,
  silentLogger,
  tempHome,
  testConfig,
  testProfile,
} from './helpers.ts'

const manifest = (id: string, replaces?: { widget: string; actions: string[] }) =>
  defineManifest({
    id,
    name: id,
    version: '0.1.0',
    description: 'test',
    apiVersion: SDK_API_VERSION,
    ...(replaces === undefined ? {} : { replaces }),
  })

let seen: PluginContext | null = null
const read = (id: string) =>
  implement(
    defineAction({
      name: `${id}.read`,
      description: 'x',
      input: z.object({}),
      output: z.object({}),
    }),
    (_, ctx) => {
      seen = ctx
      return {}
    },
  )
const write = (id: string) =>
  implement(
    defineAction({
      name: `${id}.write`,
      description: 'x',
      input: z.object({}),
      output: z.object({}),
      mutates: true,
    }),
    () => ({}),
  )
const job = (name: string, mode?: 'shadow' | 'write') =>
  defineJob({
    name,
    description: 'x',
    schedule: '* * * * *',
    ...(mode === undefined ? {} : { mode }),
    run: () => undefined,
  })

/** A plugin that takes over v0.1's widget of the same name, with two actions and three jobs. */
const replacing = (id: string): PluginDef =>
  definePlugin({
    manifest: manifest(id, { widget: id, actions: [`${id}_history`, `${id}_log`] }),
    actions: [read(id), write(id)],
    jobs: [job(`${id}.import`, 'shadow'), job(`${id}.export`, 'write'), job(`${id}.always`)],
  })
const plain = (id: string): PluginDef =>
  definePlugin({ manifest: manifest(id), actions: [read(id), write(id)] })

function hostFor(plugins: readonly PluginDef[], modes?: PluginModes) {
  const { ai } = fakeAi()
  return new PluginHost(new PluginRegistry(plugins), {
    bus: new EventBus(silentLogger()),
    log: silentLogger(),
    ai,
    profile: () => testProfile(),
    ...(modes === undefined ? {} : { modes }),
  })
}

async function migratedDb() {
  const db = openDatabase(':memory:')
  await migrate(db.sqlite, [CORE_MIGRATIONS])
  return db
}

describe('plugin modes', () => {
  it('start in shadow for plugins that replace a v0.1 widget, and in write for the rest', () => {
    const modes = PluginModes.defaults([plain('a'), replacing('b')])
    expect(modes.get('a')).toBe('write')
    expect(modes.get('b')).toBe('shadow')
    expect(modes.get('legacy')).toBe('write')
    expect(modes.hiddenLegacyActions()).toEqual(new Set())
  })

  it("read the saved mode, and hide a written plugin's v0.1 actions", async () => {
    const db = await migratedDb()
    await saveMode(db, 'b', 'write')
    await saveMode(db, 'c', 'shadow')
    const modes = await PluginModes.open(db, [replacing('b'), replacing('c')])
    expect(modes.get('b')).toBe('write')
    expect(modes.get('c')).toBe('shadow')
    expect(modes.hiddenLegacyActions()).toEqual(new Set(['b_history', 'b_log']))
    db.close()
  })

  it("refuse a shadow plugin's changing actions and AI calls, and run its reads", async () => {
    const host = hostFor([replacing('b')])
    expect(await host.call('b.write', {})).toEqual({
      ok: false,
      status: 409,
      error: 'read_only',
      message: expect.stringContaining('read-only until its cutover') as string,
    })
    expect(await host.call('b.read', {})).toEqual({ ok: true, output: {} })
    expect(seen?.mode()).toBe('shadow')
    await expect(
      seen?.ai.ask({ messages: [{ role: 'user', content: 'hi' }], maxTokens: 10 }),
    ).rejects.toMatchObject({ code: 'read_only', status: 409 })
  })

  it('allow everything once the plugin is in write mode', async () => {
    const db = await migratedDb()
    await saveMode(db, 'b', 'write')
    const host = hostFor([replacing('b')], await PluginModes.open(db, [replacing('b')]))
    expect(await host.call('b.write', {})).toEqual({ ok: true, output: {} })
    expect(await host.call('b.read', {})).toEqual({ ok: true, output: {} })
    expect(seen?.mode()).toBe('write')
    db.close()
  })

  it("schedule only the jobs for the plugin's mode", async () => {
    expect(
      hostFor([replacing('b')])
        .jobs()
        .map((j) => j.name),
    ).toEqual(['b.import', 'b.always'])
    const db = await migratedDb()
    await saveMode(db, 'b', 'write')
    const host = hostFor([replacing('b')], await PluginModes.open(db, [replacing('b')]))
    expect(host.jobs().map((j) => j.name)).toEqual(['b.export', 'b.always'])
    db.close()
  })

  it('leave plugins without one alone', async () => {
    expect(await hostFor([plain('a')]).call('a.write', {})).toEqual({ ok: true, output: {} })
  })

  it.each<[string, PluginDef[], RegExp]>([
    [
      'a replaced widget key that is not one',
      [definePlugin({ manifest: manifest('a', { widget: 'A B', actions: ['a_x'] }) })],
      /replaces\.widget/,
    ],
    [
      'no replaced actions',
      [definePlugin({ manifest: manifest('a', { widget: 'a', actions: [] }) })],
      /replaces\.actions/,
    ],
    [
      'two plugins replacing one widget',
      [
        replacing('a'),
        definePlugin({ manifest: manifest('b', { widget: 'a', actions: ['b_x'] }) }),
      ],
      /already replaces "widget:a"/,
    ],
    [
      'a shadow job in a plugin that replaces nothing',
      [definePlugin({ manifest: manifest('a'), jobs: [job('a.x', 'shadow')] })],
      /only in shadow mode/,
    ],
  ])('are checked at startup: %s', (_, plugins, error) => {
    expect(() => new PluginRegistry(plugins)).toThrow(error)
  })
})

describe('ctx.db', () => {
  it("reaches the plugin's own tables through the host", async () => {
    const { ai } = fakeAi()
    const host = new PluginHost(new PluginRegistry([examplePlugin]), {
      bus: new EventBus(silentLogger()),
      log: silentLogger(),
      ai,
      profile: () => testProfile(),
      db: testDb(examplePlugin.migrations),
    })
    expect(await host.call('example.addNote', { text: 'hi' })).toEqual({
      ok: true,
      output: { id: 1 },
    })
    expect(await host.call('example.notes', {})).toMatchObject({
      ok: true,
      output: { notes: [{ id: 1, text: 'hi' }] },
    })
  })
})

describe('cli plugins', () => {
  let home: string
  let cleanup: () => Promise<void>
  beforeEach(async () => {
    ;({ home, cleanup } = await tempHome())
    const db = openDatabase(resolvePaths(home).db)
    await migrate(db.sqlite, [CORE_MIGRATIONS])
    db.close()
  })
  afterEach(async () => {
    await cleanup()
  })

  it("switches a mode both ways, moving the assistant's area with it", async () => {
    const config = testConfig(home)
    const b = replacing('b')
    const note = 'Uses an unofficial API.'
    const plugins = [plain('a'), { ...b, manifest: { ...b.manifest, experimental: note } }]
    expect(await listPlugins(config, plugins)).toEqual([
      { id: 'a', name: 'a', replaces: null, mode: 'write', experimental: null },
      { id: 'b', name: 'b', replaces: 'b', mode: 'shadow', experimental: note },
    ])
    const areas = async () => {
      const db = openDatabase(resolvePaths(home).db)
      const store = await AssistantStore.open(db, silentLogger(), () => '2026-01-01')
      db.close()
      return store.get().areas
    }

    expect(await setPluginMode(config, 'b', 'write', plugins)).toMatchObject({ mode: 'write' })
    expect((await listPlugins(config, plugins))[1]?.mode).toBe('write')
    expect(await areas()).toEqual({ b: 'core' })

    await setPluginMode(config, 'b', 'shadow', plugins)
    expect((await listPlugins(config, plugins))[1]?.mode).toBe('shadow')
    expect(await areas()).toEqual({ b: 'legacy' })
  })

  it('carries switched-off v0.1 tools over to their native actions, and back', () => {
    const lamp = definePlugin({
      manifest: manifest('lamp', {
        widget: 'lamp',
        actions: ['lamp_read', 'lamp_write', 'lamp_gone'],
      }),
      actions: [read('lamp'), write('lamp')],
    })
    const off = { 'legacy.lamp_read': false, 'legacy.lamp_gone': false, 'other.x': false } as const
    expect(carryToolSwitches(lamp, off, 'write')).toEqual({ ...off, 'lamp.read': false })
    expect(carryToolSwitches(lamp, { 'lamp.write': false }, 'shadow')).toEqual({
      'lamp.write': false,
      'legacy.lamp_write': false,
    })
    expect(carryToolSwitches(lamp, {}, 'write')).toEqual({})
  })

  it('refuses unknown plugins and plugins that replace nothing', async () => {
    const config = testConfig(home)
    const plugins = [plain('a')]
    await expect(setPluginMode(config, 'zz', 'write', plugins)).rejects.toThrow(/No plugin "zz"/)
    await expect(setPluginMode(config, 'a', 'shadow', plugins)).rejects.toThrow(
      /always in write mode/,
    )
  })

  it("rebuilds a plugin's v0.1 files from the database, for a rollback", async () => {
    const config = testConfig(home)
    const db = openDatabase(resolvePaths(home).db)
    await migrate(db.sqlite, [
      CORE_MIGRATIONS,
      ...new PluginRegistry([weightPlugin]).migrationSources(),
    ])
    db.sqlite
      .prepare(
        "INSERT INTO weight_entries (day, lbs, logged_at, logged_at_text) VALUES ('2026-01-02', 180.4, NULL, 'x')",
      )
      .run()
    db.close()
    const folder = join(home, 'rollback')
    await mkdir(folder)
    expect(await exportPlugin(config, 'weight', folder, [weightPlugin])).toEqual([
      { file: 'weight', results: ['0:written'] },
    ])
    expect(await readFile(join(folder, 'Weight', 'weight-log.csv'), 'utf8')).toBe(
      'date,weight_lbs,logged_at\n2026-01-02,180.4,x\n',
    )
    await expect(exportPlugin(config, 'weight', 'relative', [weightPlugin])).rejects.toThrow(
      /absolute/,
    )
    await expect(
      exportPlugin(config, 'weight', join(home, 'nope'), [weightPlugin]),
    ).rejects.toThrow(/not a folder/)
    await expect(exportPlugin(config, 'a', folder, [plain('a')])).rejects.toThrow(/no export job/)
  })
})
