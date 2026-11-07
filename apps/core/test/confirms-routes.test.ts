// The hub's side of core's questions (#290): /v1/confirms lists the ones the hub may answer and
// presses them, and assistant.ask hands the Try box the questions a turn left. Synthetic data.
import type Anthropic from '@anthropic-ai/sdk'
import { describe, expect, it } from 'vitest'
import type { FakeResponder } from '../src/ai/fake-client.ts'
import { testApp } from './helpers.ts'

const T0 = new Date('2026-03-20T12:00:00.000Z')
let clock = T0
const now = () => clock

const use = (name: string, input: unknown): Anthropic.ToolUseBlock => ({
  type: 'tool_use',
  id: 'toolu_1',
  name,
  input,
  caller: { type: 'direct' },
})

async function app(respond?: FakeResponder) {
  clock = T0
  const t = await testApp({ now, ...(respond === undefined ? {} : { respond }) })
  await t.assistant.store.addRule('Zorbulon answers in haiku.', 'chat')
  return t
}

describe('/v1/confirms (#290)', () => {
  it('lists only the hub kinds, applies a press once, and is for admins only', async () => {
    const t = await app()
    // A question the hub must never see or press: an old command's.
    t.confirms.on('zcommand', () => Promise.resolve('Ran it.'))
    const [[run] = []] = await t.confirms.ask('zcommand', { command: '/zorbulon' })
    const edit = await t.host.call('assistant.rules', {
      action: 'edit',
      id: '3',
      text: 'Zorbulon answers in limericks.',
    })
    expect(edit).toMatchObject({ ok: true, output: { pending: true } })
    const asked = (edit as { output: { confirm: { id: number } } }).output.confirm.id

    const widget = await t.tokens.create('widget:example', ['plugin:example'])
    expect((await t.call('GET', '/v1/confirms', { token: widget.token })).status).toBe(403)
    const press = (id: number, button: string, token = t.admin) =>
      t.call('POST', `/v1/confirms/${String(id)}/press`, { token, body: { button } })
    expect((await press(asked, 'confirm', widget.token)).status).toBe(403)

    const list = await t.call('GET', '/v1/confirms', { token: t.admin })
    expect(await list.json()).toEqual({
      pending: [
        {
          id: asked,
          kind: 'rule-change',
          created: T0.toISOString(),
          expires: new Date(T0.getTime() + 10 * 60_000).toISOString(),
          title: 'Change rule 3',
          change: 'Zorbulon answers in limericks.',
        },
      ],
    })
    // The old command's question: as if it didn't exist, from the hub.
    const commandId = Number(/^wc:(\d+):/.exec(run?.callback_data ?? '')?.[1])
    expect((await press(commandId, 'run')).status).toBe(404)
    const nope = await press(asked, 'nope')
    expect([nope.status, ((await nope.json()) as { error: string }).error]).toEqual([
      400,
      'invalid_input',
    ])
    expect(
      (await t.call('POST', `/v1/confirms/${String(asked)}/press`, { token: t.admin, body: {} }))
        .status,
    ).toBe(400)

    const done = await press(asked, 'confirm')
    expect(await done.json()).toEqual({
      result: '✅ Rule 3 changed: Zorbulon answers in limericks.',
    })
    expect(t.assistant.store.get().rules[2]?.text).toBe('Zorbulon answers in limericks.')
    const again = await press(asked, 'confirm')
    expect([again.status, await again.json()]).toEqual([409, { error: 'not_pending' }])
  })

  it('a press after 10 minutes is expired and changes nothing', async () => {
    const t = await app()
    const out = await t.host.call('assistant.rules', { action: 'remove', id: '3' })
    const id = (out as { output: { confirm: { id: number } } }).output.confirm.id
    clock = new Date(T0.getTime() + 10 * 60_000)
    const res = await t.call('POST', `/v1/confirms/${String(id)}/press`, {
      token: t.admin,
      body: { button: 'confirm' },
    })
    expect([res.status, await res.json()]).toEqual([409, { error: 'expired' }])
    expect(t.assistant.store.get().rules[2]?.text).toBe('Zorbulon answers in haiku.')
  })
})

describe('a hub Cancel (#290)', () => {
  it('answers the cancelled line and changes nothing', async () => {
    const t = await app()
    const out = await t.host.call('assistant.rules', { action: 'remove', id: '3' })
    const id = (out as { output: { confirm: { id: number } } }).output.confirm.id
    const res = await t.call('POST', `/v1/confirms/${String(id)}/press`, {
      token: t.admin,
      body: { button: 'cancel' },
    })
    expect(await res.json()).toEqual({ result: '✖ Cancelled. Nothing ran.' })
    expect(t.assistant.store.get().rules[2]?.text).toBe('Zorbulon answers in haiku.')
    const list = await t.call('GET', '/v1/confirms', { token: t.admin })
    expect(await list.json()).toEqual({ pending: [] })
  })
})

describe('assistant.ask hands the Try box its questions (#290)', () => {
  it('answers with the confirm a scripted edit left', async () => {
    let n = 0
    const t = await app((req) => {
      if (req.output_config?.format !== undefined) return { text: 'not json' }
      n++
      return n === 1
        ? { content: [use('assistant_rules', { action: 'remove', id: '3' })] }
        : { text: 'Press Confirm to remove it.' }
    })
    const out = await t.host.call('assistant.ask', { text: 'Forget the haiku rule.' })
    expect(out).toMatchObject({
      ok: true,
      output: {
        confirms: [
          {
            kind: 'rule-change',
            title: 'Remove rule 3',
            change: 'remove it',
            detail: 'Zorbulon answers in haiku.',
          },
        ],
      },
    })
    expect(t.assistant.store.get().rules).toHaveLength(3)
  })
})
