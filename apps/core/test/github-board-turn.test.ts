// Silas and the GitHub portal's boards (#1250, ADR-0067): a turn reads a board and answers from
// it; a turn that asks for a move holds it behind Run with no request to GitHub, and Run makes
// the one write as Silas's. The fake AI client, core's Telegram door on the fake client, and the
// real GitHub portal on a fake GitHub with made-up repositories: nothing reaches Claude,
// Telegram or GitHub.
import type Anthropic from '@anthropic-ai/sdk'
import { beforeEach, describe, expect, it } from 'vitest'
import { githubPlugin } from '../../../plugins/github/server/index.ts'
import { writes } from '../../../plugins/github/server/schema.ts'
import { boardFetch, boardWorld } from '../../../plugins/github/test/fake-board.ts'
import { ALPHA, TOKEN } from '../../../plugins/github/test/fake-github.ts'
import type { FakeResponder } from '../src/ai/fake-client.ts'
import { OUTSIDE_HOLD } from '../src/assistant/outside.ts'
import { registerHeld } from '../src/confirm/held.ts'
import { ConfirmService } from '../src/confirm/service.ts'
import { PluginCommands } from '../src/telegram/commands.ts'
import { OUTSIDE_LEAD, TelegramDispatch } from '../src/telegram/dispatch.ts'
import { FakeTelegramClient } from '../src/telegram/fake-client.ts'
import { silentLogger, testApp } from './helpers.ts'
import { CHAT, script, signal, use } from './outside-door.ts'

let gh = boardFetch()
beforeEach(() => {
  gh = boardFetch(boardWorld())
})

/** Core on the fakes with the GitHub portal, its token stored and its boards read once. */
async function door(respond: FakeResponder) {
  const t = await testApp({ plugins: [githubPlugin({ fetch: gh.http })], respond })
  await t.secrets.set('github.token', TOKEN)
  const read = await t.host.call('github.refreshBoards', {})
  if (!read.ok) throw new Error(read.error)
  const client = new FakeTelegramClient()
  const log = silentLogger()
  const confirms = new ConfirmService({ db: t.db, client, log })
  registerHeld(confirms, { host: t.host, may: (a) => t.assistant.may(a), log })
  const dispatch = new TelegramDispatch({
    client,
    assistant: t.assistant,
    log,
    commands: new PluginCommands(t.host, log),
    confirms,
  })
  const type = (text: string) => dispatch.message(CHAT, text, signal())
  /** The tool results the n-th request to Claude carried. */
  const results = (n: number) =>
    t.fakeAi.requests[n]?.messages.at(-1)?.content as Anthropic.ToolResultBlockParam[]
  const press = (data: string) =>
    dispatch.callback(
      CHAT,
      {
        update_id: 1,
        callback_query: {
          id: 'cb1',
          data,
          message: { message_id: 77, chat: { id: CHAT, type: 'private' } },
        },
      },
      data,
      signal(),
    )
  const run = () =>
    client.delivered
      .at(-1)
      ?.reply_markup?.inline_keyboard.flat()
      .find((k) => k.text.includes('Run'))?.callback_data ?? ''
  return { t, client, type, results, press, run }
}

/** What reached GitHub that wasn't a read. */
const written = () =>
  gh.calls.filter((c) => c.method !== 'GET').map((c) => [c.method, c.path, c.body])

describe('Silas and the boards (#1250)', () => {
  it('reads a board when asked what is next, and answers from it', async () => {
    const d = await door(
      script(
        { content: [use('github_board', { repo: ALPHA })] },
        { text: 'Next on alpha is O1, then the findings, then O2.' },
      ),
    )
    const before = gh.calls.length
    await d.type("What's next on the alpha board?")

    const offered = (d.t.fakeAi.requests[0]?.tools ?? []).map((x) => (x as Anthropic.Tool).name)
    expect(offered).toEqual(
      expect.arrayContaining([
        'github_boards',
        'github_board',
        'github_moveCard',
        'github_moveIssue',
      ]),
    )
    // The board came from the portal's tables, as outside text: titles, never a body.
    const read = d.results(1)[0]?.content as string
    expect(read.startsWith('<outside source="tool">')).toBe(true)
    expect(read).toContain('First made-up outcome')
    expect(read).not.toContain('A made-up card body')
    expect(d.client.delivered.at(-1)?.text).toBe('Next on alpha is O1, then the findings, then O2.')
    expect(gh.calls.length).toBe(before)
  })

  it('holds a move behind Run with no request to GitHub; Run makes the one write as Silas', async () => {
    const move = { repo: ALPHA, card: 2, after: 1 }
    const d = await door(
      script(
        { content: [use('github_board', { repo: ALPHA })] },
        { content: [use('github_moveCard', move)] },
        { text: 'Moving O2 above the findings waits for your Run.' },
      ),
    )
    const before = gh.calls.length
    await d.type('Move O2 up above the findings on the alpha board.')

    // Held: Claude was told why, nothing reached GitHub, and the question shows the whole call.
    expect(JSON.parse(d.results(2)[0]?.content as string)).toEqual({
      held: true,
      reason: OUTSIDE_HOLD,
    })
    expect(gh.calls.length).toBe(before)
    const question = d.client.delivered.at(-1)?.text ?? ''
    expect(question).toContain(OUTSIDE_LEAD)
    expect(question).toContain('Move a milestone on the board')
    expect(question).toContain(`<code>${JSON.stringify(move)}</code>`)
    // The portal's own line for the held call, from the stored board: what a list shows of it.
    expect(await d.t.host.describe('github.moveCard', move)).toBe(
      "Move O2 above Findings on alpha's board",
    )

    // Run: one place call, no lane change, recorded as Silas's.
    await d.press(d.run())
    expect(written()).toEqual([
      [
        'POST',
        '/graphql',
        expect.objectContaining({ variables: { p: 'PVT_one', i: 'PVTI_1002', a: 'PVTI_1001' } }),
      ],
    ])
    const rows = await d.t.db.plugins.select().from(writes)
    expect(rows.map((r) => [r.door, r.kind, r.number, r.outcome])).toEqual([
      ['silas', 'card-place', 2, 'done'],
    ])
  })

  it('moves at once for a press in the portal’s own body, recorded as the body’s', async () => {
    const d = await door(script({ text: 'unused' }))
    const widget = (await d.t.tokens.create('widget:github', ['plugin:github'])).token
    const res = await d.t.call('POST', '/v1/actions/github.moveCard', {
      token: widget,
      body: { repo: ALPHA, card: 2, after: 1 },
    })
    expect(res.status).toBe(200)
    expect(written()).toHaveLength(1)
    const rows = await d.t.db.plugins.select().from(writes)
    expect(rows.map((r) => [r.door, r.kind, r.number, r.outcome])).toEqual([
      ['body', 'card-place', 2, 'done'],
    ])
  })

  it('refuses a move the host is asked for with no caller, before any request', async () => {
    const d = await door(script({ text: 'unused' }))
    const out = await d.t.host.call('github.moveCard', { repo: ALPHA, card: 2, after: 1 })
    expect(out).toMatchObject({ ok: false, error: 'not_allowed' })
    expect(written()).toEqual([])
    const rows = await d.t.db.plugins.select().from(writes)
    expect(rows.map((r) => [r.door, r.outcome])).toEqual([['other', 'refused']])
  })
})
