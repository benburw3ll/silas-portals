// #504: the command bar's routes. The example portal's /echo and a synthetic portal only, the fake
// AI client, and invented words.
import { defineCommand, defineManifest, definePlugin, SDK_API_VERSION } from '@silas/sdk'
import { pino } from 'pino'
import { describe, expect, it } from 'vitest'
import { SqliteLedger } from '../src/ai/ledger.ts'
import { examplePlugin, testApp } from './helpers.ts'

const zorb = (id: string, command: string) =>
  definePlugin({
    manifest: defineManifest({
      id,
      name: 'Example Portal',
      version: '0.1.0',
      description: 'An invented portal.',
      apiVersion: SDK_API_VERSION,
    }),
    commands: [
      defineCommand({
        command,
        description: 'Glows, slowly.',
        timeoutMs: 50,
        run: (arg, ctx) =>
          arg === 'stall'
            ? new Promise((_, reject) => {
                ctx.signal.addEventListener('abort', () => {
                  reject(new Error('cut off'))
                })
              })
            : { text: 'Glowing.', photo: { mediaType: 'image/png', data: new Uint8Array([1, 2]) } },
      }),
    ],
  })

/** Core's log as lines, to prove what it never holds. */
function capture() {
  const lines: string[] = []
  return { lines, log: pino({ level: 'debug' }, { write: (s: string) => lines.push(s) }) }
}

describe('/v1/commands (#504)', () => {
  it("lists the running portals' commands and runs one with its reply and buttons", async () => {
    const { lines, log } = capture()
    const t = await testApp({ plugins: [examplePlugin, zorb('zorb', 'glow')], log })
    const bar = (await t.tokens.create('bar', ['commands'])).token
    const list = await (await t.call('GET', '/v1/commands', { token: bar })).json()
    expect(list).toEqual({
      commands: expect.arrayContaining([
        {
          command: 'echo',
          description: 'Repeats what you send it.',
          portal: 'example',
          portalName: 'Example',
        },
        {
          command: 'glow',
          description: 'Glows, slowly.',
          portal: 'zorb',
          portalName: 'Example Portal',
        },
      ]) as unknown,
    })
    const run = (command: string, arg?: string) =>
      t.call('POST', '/v1/commands/run', { token: bar, body: { command, arg } })
    // Read as Telegram reads a line: the name lowercased, the arg's words single-spaced.
    const res = await run('Echo', '  zorbulon \n purple ')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      text: '**Echo:** zorbulon purple',
      buttons: [[{ text: 'Ping', command: '/echo ping' }]],
      photo: null,
    })
    // A button's slash line, split by the bar into command and arg.
    expect(await (await run('/echo', 'ping')).json()).toMatchObject({ text: '**Echo:** ping' })
    expect(await (await run('glow')).json()).toMatchObject({ photo: 'data:image/png;base64,AQI=' })
    expect((await run('glow', 'stall')).status).toBe(503)
    expect((await run('echo; rm')).status).toBe(400)
    // The command and its portal are logged; never the arg or the reply.
    const logged = lines.join('\n')
    expect(logged).toContain('"command":"echo"')
    expect(logged).toContain('"portal":"example"')
    expect(logged).not.toContain('zorbulon')
    expect(logged).not.toContain('Glowing')
  })

  it("answers 404 for a switched-off portal's command and for core's own", async () => {
    const t = await testApp({ off: [zorb('zorb', 'glow')] })
    const bar = (await t.tokens.create('bar', ['commands'])).token
    const run = (command: string) =>
      t.call('POST', '/v1/commands/run', { token: bar, body: { command, arg: '' } })
    const off = await run('glow')
    expect(off.status).toBe(404)
    expect(await off.json()).toMatchObject({ error: 'portal_off' })
    for (const own of ['reset', '/rules', 'automations', 'help']) {
      expect((await run(own)).status, own).toBe(404)
    }
    const listed = (await (await t.call('GET', '/v1/commands', { token: bar })).json()) as {
      commands: { command: string }[]
    }
    expect(listed.commands.map((c) => c.command)).toEqual(['echo'])
  })

  it('asks Silas for a plan under the AI caps, and is refused once they are reached', async () => {
    const { lines, log } = capture()
    const t = await testApp({ respond: () => ({ text: 'Purple, mostly.' }), log })
    const bar = (await t.tokens.create('bar', ['commands'])).token
    const ask = () =>
      t.call('POST', '/v1/commands/plan', { token: bar, body: { text: 'Zorbulon colour?' } })
    const res = await ask()
    expect(res.status).toBe(200)
    const answer = (await res.json()) as { text: string; usd: number; plan: unknown }
    // Nothing was held, so there is no plan: the answer alone.
    expect(answer).toMatchObject({ text: 'Purple, mostly.', plan: null })
    expect(typeof answer.usd).toBe('number')
    expect(t.fakeAi.requests).toHaveLength(1)

    // The old route that let a write run at once is gone (ADR-0049).
    const old = await t.call('POST', '/v1/commands/ask', { token: bar, body: { text: 'Hi' } })
    expect(old.status).toBe(404)
    // The day's cap is spent: the caps' own answer, as the hub's Ask gets it, and no AI call.
    await new SqliteLedger(t.db).record(
      {
        at: new Date(),
        source: 'core:other',
        model: 'claude-haiku-5-5',
        usage: { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 },
        usd: 1,
        stop: 'end_turn',
        estimated: false,
      },
      'UTC',
    )
    const refused = (await (await ask()).json()) as { text: string; usd: number }
    expect(refused.text).toMatch(/daily AI cap/)
    expect(refused.usd).toBe(0)
    expect(t.fakeAi.requests).toHaveLength(1)
    // Neither the question nor the answer is logged.
    expect(lines.join('\n')).not.toContain('Zorbulon colour')
    expect(lines.join('\n')).not.toContain('Purple')
  })
})

describe('an unlisted alias (#1499)', () => {
  it('answers when typed but is left out of the list', async () => {
    const alias = definePlugin({
      manifest: defineManifest({
        id: 'zorb',
        name: 'Example Portal',
        version: '0.1.0',
        description: 'An invented portal.',
        apiVersion: SDK_API_VERSION,
      }),
      commands: ['glow', 'glows'].map((command) =>
        defineCommand({
          command,
          description: command === 'glow' ? 'Glows (/glows too).' : 'The same as /glow',
          ...(command === 'glow' ? {} : { listed: false as const }),
          run: () => ({ text: 'Glowing.' }),
        }),
      ),
    })
    const t = await testApp({ plugins: [alias] })
    const bar = (await t.tokens.create('bar', ['commands'])).token
    const list = (await (await t.call('GET', '/v1/commands', { token: bar })).json()) as {
      commands: { command: string }[]
    }
    expect(list.commands.map((c) => c.command)).toEqual(['glow'])
    const res = await t.call('POST', '/v1/commands/run', { token: bar, body: { command: 'glows' } })
    expect(await res.json()).toMatchObject({ text: 'Glowing.' })
  })
})
