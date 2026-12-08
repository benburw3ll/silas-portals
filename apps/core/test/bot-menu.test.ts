// The bot's menu follows the portals (#203): a new command is in it after the next start with no
// manual step, an unchanged menu makes no call, a failure is tried again at the next start only,
// and a portal switched off is in neither the menu nor /help. Temp homes and a fake client only.
import type { PluginDef } from '@silas/sdk'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Config } from '../src/config.ts'
import { startCore, type RunningCore } from '../src/core.ts'
import { openDatabase } from '../src/db/client.ts'
import { switchPlugins } from '../src/ops/plugins.ts'
import { resolvePaths } from '../src/paths.ts'
import { FakeTelegramClient } from '../src/telegram/fake-client.ts'
import { TelegramStore } from '../src/telegram/store.ts'
import { examplePlugin, tempHome, testConfig } from './helpers.ts'

const CHAT = 4242
/** /day leads the menu, then the portals' log commands, then core's rest; /ask is left out (#1439). */
const CORE_FIRST = ['day']
const CORE_REST = [
  'think',
  // The list first, then one Save (#1002).
  'hold',
  'rules',
  // What Silas keeps, beside the rules (#152).
  'memory',
  // In /help's order, so the inbox is a tap away on the phone (#1077).
  'proposals',
  'automations',
  'finding',
  'reset',
  'help',
]
const CORE_MENU = [...CORE_FIRST, ...CORE_REST]

/** The example portal, as one that isn't devOnly: on until the owner switches it off. */
const regular: PluginDef = {
  ...examplePlugin,
  manifest: { ...examplePlugin.manifest, devOnly: false },
}
const echo = examplePlugin.commands.find((c) => c.command === 'echo')
if (echo === undefined) throw new Error('the example portal lost /echo')
/** The same portal in a newer build, with one more command. */
const newer: PluginDef = {
  ...regular,
  commands: [
    ...regular.commands,
    { ...echo, command: 'echo_twice', description: 'Says it twice.' },
  ],
}

let home: string
let cleanup: () => Promise<void>
let core: RunningCore | undefined
beforeEach(async () => {
  ;({ home, cleanup } = await tempHome())
})
afterEach(async () => {
  await core?.stop('test done')
  core = undefined
  await cleanup()
})

/** Starts core with these portals and a fake bot, and waits until the menu is decided. */
async function start(config: Config, plugins: PluginDef[], client = new FakeTelegramClient()) {
  await core?.stop('restart')
  core = await startCore(config, {
    stdout: false,
    plugins,
    telegramClient: client,
    backSettleMs: 0,
  })
  const sync = await core.menu
  const sets = client.calls.filter((c) => c.method.startsWith('setMy'))
  const menu = sets.flatMap((c) =>
    c.method === 'setMyCommands' ? [c.commands.map((m) => m.command)] : [],
  )
  return { sync, sets: sets.map((c) => c.method), menu, client }
}

/** A home that ran a dev core once, with Telegram on and the owner's chat set. */
async function telegramHome(): Promise<Config> {
  const config = testConfig(home)
  await start(config, [])
  await core?.stop('prepared')
  core = undefined
  const db = openDatabase(resolvePaths(home).db)
  await new TelegramStore(db).update({ mode: 'on', chatId: CHAT })
  db.close()
  return config
}

// Each test starts core more than once: room for a busy CI runner, where 5 s ran out (#628).
describe("The bot's menu follows the portals", { timeout: 30_000 }, () => {
  it('has a new command after the next start, with no manual step', async () => {
    const config = await telegramHome()
    // The assistant's settings were never saved: the name and descriptions stay the owner's.
    expect(await start(config, [regular])).toMatchObject({
      sync: 'set',
      sets: ['setMyCommands'],
      menu: [[...CORE_FIRST, 'echo', ...CORE_REST]],
    })
    expect(await start(config, [newer])).toMatchObject({
      sync: 'set',
      sets: ['setMyCommands'],
      menu: [[...CORE_FIRST, 'echo', 'echo_twice', ...CORE_REST]],
    })
  })

  it('makes no call while nothing changed, and tries a failure again at the next start only', async () => {
    const config = await telegramHome()
    const failing = new FakeTelegramClient()
    failing.fail('setMyCommands', 502, 'Bad Gateway')
    expect(await start(config, [regular], failing)).toMatchObject({ sync: 'failed' })
    expect(failing.calls.filter((c) => c.method === 'setMyCommands')).toHaveLength(1)
    expect(await start(config, [regular])).toMatchObject({ sync: 'set', sets: ['setMyCommands'] })
    expect(await start(config, [regular])).toMatchObject({ sync: 'unchanged', sets: [] })

    // A rename sets the profile; a 429 keeps every start quiet until its retry_after has passed.
    await core?.assistant.store.update({ name: 'Ada' })
    const limited = new FakeTelegramClient()
    limited.fail('setMyName', 429, 'Too Many Requests', 1, 600)
    expect(await start(config, [regular], limited)).toMatchObject({
      sync: 'failed',
      sets: ['setMyName'],
    })
    expect(await start(config, [regular])).toMatchObject({ sync: 'waiting', sets: [] })
    // A run from source never touches the live bot.
    const live: Config = { ...config, telegramKey: 'live' }
    expect(await start(live, [regular])).toMatchObject({ sync: 'dev', sets: [] })
  })

  it("leaves a switched-off portal's commands out of the menu and /help", async () => {
    const config = await telegramHome()
    await start(config, [regular])
    await core?.stop('switching')
    core = undefined
    await switchPlugins(config, ['example'], false, [regular])

    const { sync, menu, client } = await start(config, [regular])
    expect(sync).toBe('set')
    expect(menu).toEqual([CORE_MENU])
    client.push({
      update_id: 1,
      message: { message_id: 1, chat: { id: CHAT, type: 'private' }, text: '/help' },
    })
    const deadline = Date.now() + 5_000
    while (client.sent.length === 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10))
    }
    const help = client.sent.map((m) => m.text).join('\n')
    expect(help).toContain('/help — this list')
    expect(help).not.toContain('Example')
    expect(help).not.toContain('/echo')
    // Two core starts and a stop: room for a busy self-hosted runner.
  }, 20_000)
})
