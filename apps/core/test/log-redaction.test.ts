// #298: an outside error's text never reaches the log. Every value here is invented.
import {
  defineAction,
  defineCommand,
  defineManifest,
  definePlugin,
  implement,
  SDK_API_VERSION,
} from '@silas/sdk'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { createLogger, flushLogger } from '../src/log.ts'
import { Scrubber } from '../src/secrets/scrubber.ts'
import { PluginCommands } from '../src/telegram/commands.ts'
import { TelegramDispatch } from '../src/telegram/dispatch.ts'
import { FakeTelegramClient } from '../src/telegram/fake-client.ts'
import { tempHome, testApp } from './helpers.ts'

// Assembled at runtime, so no secret-shaped string sits in the source.
const PLANTED = ['zorbulon', 'planted', 'Qx7Vb2', 'Lm9Tz4'].join('')
const CHAT = 'Zorbulon asked the moon for purple pancakes'
const HEALTH = '97.4321'
/** The owner's typed words, and a row's, as a portal could carry them into an error. */
const TYPED = 'zorb Glorp the velvet hamster hums at dawn'
const ROW = 'Feed the glimmer lamp'

/** An outside service's error, with the seeded values everywhere an error can carry them. */
function outsideError(): Error {
  return Object.assign(new Error(`upstream refused: ${CHAT}`), {
    code: 'E_ZORBULON',
    status: 502,
    response: { data: { said: CHAT, pulse: HEALTH, key: PLANTED } },
    body: `{"pulse":${HEALTH}}`,
    errors: [new Error(PLANTED)],
    cause: new Error(`with ${PLANTED} for ${HEALTH}`),
  })
}

const zorb = definePlugin({
  manifest: defineManifest({
    id: 'zorb',
    name: 'Example Portal',
    version: '0.1.0',
    description: 'test',
    apiVersion: SDK_API_VERSION,
  }),
  actions: [
    implement(
      defineAction({
        name: 'zorb.fail',
        description: 'test',
        input: z.object({}),
        output: z.object({}),
        tool: false,
      }),
      () => {
        throw outsideError()
      },
    ),
  ],
  commands: [
    defineCommand({
      command: 'zorb',
      description: 'test',
      run: (arg) => {
        // A button built from a row's words that comes out over Telegram's 64 bytes.
        if (arg === 'button') {
          const command = `/zorb tick ${ROW} ${ROW} ${ROW}`
          return { text: 'Saved.', buttons: [[{ text: `Tick ${ROW}`, command }]] }
        }
        throw outsideError()
      },
      // A claim that puts the words it read into its error.
      claim: (text) => {
        if (text.startsWith('zorb ')) throw Object.assign(outsideError(), { read: text })
        return null
      },
    }),
  ],
})

let dir: string
let cleanup: () => Promise<void>
beforeEach(async () => {
  ;({ home: dir, cleanup } = await tempHome())
})
afterEach(async () => {
  vi.restoreAllMocks()
  await cleanup()
})

const lines = (text: string) =>
  text
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { msg: string; err?: unknown })

describe('outside errors in the log', () => {
  it('keeps no seeded secret, chat text or health value, from an action or a route', async () => {
    // A logger like core's, whose scrubber doesn't know the secret: errFields alone must drop it.
    const file = join(dir, 'logs', 'core.log')
    const log = createLogger({ level: 'info', file, stdout: false, scrubber: new Scrubber() })
    const t = await testApp({ plugins: [zorb], log })

    expect(await t.host.call('zorb.fail', {})).toEqual({
      ok: false,
      status: 500,
      error: 'action_failed',
    })
    vi.spyOn(t.scheduler, 'list').mockRejectedValue(outsideError())
    const res = await t.call('GET', '/v1/jobs', { token: t.admin })
    expect(res.status).toBe(500)
    await flushLogger(log)

    const text = await readFile(file, 'utf8')
    for (const seeded of [PLANTED, CHAT, HEALTH, 'upstream refused']) {
      expect(text).not.toContain(seeded)
    }
    const failed = lines(text).filter(
      (l) => l.msg === 'action failed' || l.msg === 'request failed',
    )
    expect(failed.map((l) => l.msg).sort()).toEqual(['action failed', 'request failed'])
    for (const line of failed) {
      expect(line.err).toEqual({ name: 'Error', code: 'E_ZORBULON', status: 502 })
    }
  })

  it("keeps them out from a portal's command, claim and reply through Telegram", async () => {
    const file = join(dir, 'logs', 'core.log')
    const log = createLogger({ level: 'info', file, stdout: false, scrubber: new Scrubber() })
    const t = await testApp({ plugins: [zorb], log })
    const client = new FakeTelegramClient()
    const commands = new PluginCommands(t.host, log)
    const dispatch = new TelegramDispatch({ client, assistant: t.assistant, log, commands })
    const signal = new AbortController().signal

    await dispatch.message(4242, '/zorb', signal)
    await dispatch.message(4242, '/zorb button', signal)
    await dispatch.message(4242, TYPED, signal)
    // The command bar's door runs the same command through the same path.
    const bar = commands.find('zorb')
    if (bar === undefined) throw new Error('no /zorb')
    await expect(commands.reply(bar, '', signal)).rejects.toThrow('/zorb failed')
    await flushLogger(log)

    const text = await readFile(file, 'utf8')
    for (const seeded of [PLANTED, CHAT, HEALTH, 'upstream refused', TYPED, ROW]) {
      expect(text).not.toContain(seeded)
    }
    const faults = lines(text).filter((l) =>
      [
        'a command failed',
        'a plugin command failed to check a message',
        "a command ran, but its reply couldn't be shown",
      ].includes(l.msg),
    )
    expect(faults.map((l) => l.msg).sort()).toEqual([
      'a command failed',
      'a command failed',
      "a command ran, but its reply couldn't be shown",
      'a plugin command failed to check a message',
    ])
    expect(faults.find((l) => l.msg === 'a command failed')?.err).toEqual({
      name: 'Error',
      code: 'E_ZORBULON',
      status: 502,
    })
  })

  it('would have logged them whole without errFields (the control)', async () => {
    const file = join(dir, 'logs', 'control.log')
    const log = createLogger({ level: 'info', file, stdout: false, scrubber: new Scrubber() })
    log.error({ err: outsideError() }, 'the old way')
    await flushLogger(log)
    const text = await readFile(file, 'utf8')
    for (const seeded of [PLANTED, CHAT, HEALTH]) expect(text).toContain(seeded)
  })
})
