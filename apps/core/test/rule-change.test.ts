// Changing and removing a standing rule (#290): a preview and a Confirm press within 10 minutes,
// through the fake AI and Telegram clients on a fake clock. Synthetic rules only; the log lines
// these tests capture never hold a rule's text.
import type Anthropic from '@anthropic-ai/sdk'
import { pino } from 'pino'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FakeReply, FakeResponder } from '../src/ai/fake-client.ts'
import { actionSchemas } from '../src/plugins/tools.ts'
import type { SendMessage, TgUpdate } from '../src/telegram/client.ts'
import { testApp, type TestApp } from './helpers.ts'

const CHAT = 1001
const T0 = new Date('2026-03-20T12:00:00.000Z')
let clock = T0
const now = () => clock
const MIN = 60_000

const TEXTS = ['Zorbulon answers in haiku.', 'Zorbulon never hums.', 'Zorbulon waves first.']

let ids = 0
const use = (name: string, input: unknown = {}): Anthropic.ToolUseBlock => ({
  type: 'tool_use',
  id: `toolu_${String(++ids)}`,
  name,
  input,
  caller: { type: 'direct' },
})
const script =
  (...replies: FakeReply[]): FakeResponder =>
  (req) =>
    req.output_config?.format !== undefined
      ? { text: 'not json' }
      : (replies.shift() ?? { text: 'Press Confirm to apply it.' })

let running: TestApp[] = []
let lines: string[] = []
afterEach(async () => {
  for (const t of running) await t.telegram.stop()
  running = []
  // Ids and the operation only: no rule's text, old or new, reaches the log.
  const all = lines.join('\n')
  for (const text of [...TEXTS, 'Zorbulon answers in limericks.']) expect(all).not.toContain(text)
  lines = []
})

async function door(respond?: FakeResponder, telegram = true): Promise<TestApp> {
  clock = T0
  const log = pino({ level: 'debug' }, { write: (s: string) => lines.push(s) })
  const t = await testApp({ now, log, ...(respond === undefined ? {} : { respond }) })
  for (const text of TEXTS) await t.assistant.store.addRule(text, 'chat')
  if (!telegram) return t
  await t.telegramStore.update({ mode: 'on', chatId: CHAT })
  await t.telegram.start()
  running.push(t)
  await vi.waitFor(() => {
    expect(t.telegram.caughtUp()).toBe(true)
  })
  return t
}

let next = 7000
async function send(t: TestApp, u: Omit<TgUpdate, 'update_id'>): Promise<void> {
  const polls = () => t.fakeTelegram.calls.filter((c) => c.method === 'getUpdates').length
  const before = polls()
  t.fakeTelegram.push({ update_id: next++, ...u })
  await vi.waitFor(() => {
    expect(polls()).toBeGreaterThan(before)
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
const press = (t: TestApp, data: string, messageId = 900) =>
  send(t, {
    callback_query: {
      id: `cb${String(next)}`,
      data,
      message: { message_id: messageId, chat: { id: CHAT, type: 'private' } },
    },
  })
const sent = (t: TestApp): SendMessage[] => t.fakeTelegram.delivered
const lastEdit = (t: TestApp) =>
  t.fakeTelegram.calls.flatMap((c) => (c.method === 'editMessage' ? [c.body.text] : [])).at(-1)
const button = (m: SendMessage | undefined, label: RegExp): string => {
  const rows = (m?.reply_markup as { inline_keyboard: { text: string; callback_data: string }[][] })
    .inline_keyboard
  const b = rows.flat().find((x) => label.test(x.text))
  if (b === undefined) throw new Error(`no ${String(label)} button`)
  return b.callback_data
}
const rules = (t: TestApp) => t.assistant.store.get().rules
const ruleOf = (t: TestApp, text: string) => rules(t).find((r) => r.text === text)

describe('editing a rule (#290)', () => {
  it('shows a preview with Confirm and Cancel, and Confirm changes it, keeping id, source and switch', async () => {
    const t = await door(
      script({
        content: [
          use('assistant_rules', {
            action: 'edit',
            id: '3',
            text: 'Zorbulon answers in limericks.',
          }),
        ],
      }),
    )
    const before = ruleOf(t, TEXTS[0] ?? '')
    await text(t, 'Change the rule about haiku to limericks.')
    const preview = sent(t).at(-1)
    expect(preview?.text).toBe(
      '<b>Change rule 3</b>\nChange: Zorbulon answers in limericks.\n<i>Zorbulon answers in haiku. → Zorbulon answers in limericks.</i>',
    )
    const labels = (preview?.reply_markup as { inline_keyboard: { text: string }[][] })
      .inline_keyboard
    expect(labels.flat().map((b) => b.text)).toEqual(['✅ Confirm', '✖ Cancel'])
    expect(ruleOf(t, TEXTS[0] ?? '')).toEqual(before)

    await press(t, button(preview, /Confirm/))
    expect(lastEdit(t)).toBe('✅ Rule 3 changed: Zorbulon answers in limericks.')
    const after = rules(t).find((r) => r.id === before?.id)
    expect(after).toEqual({ ...before, text: 'Zorbulon answers in limericks.' })
    // The log is reached: it has the change, by id, and (afterEach) no rule's text.
    expect(lines.join('\n')).toContain('rule change confirmed')
  })

  it('changes nothing on Cancel, or on a press after 10 minutes', async () => {
    const edit = { action: 'edit', id: '3', text: 'Zorbulon answers in limericks.' }
    const t = await door(
      script(
        { content: [use('assistant_rules', edit)] },
        { text: 'Ok.' },
        { text: 'You are welcome.' },
        {
          content: [use('assistant_rules', edit)],
        },
      ),
    )
    await text(t, 'Change the haiku rule.')
    await press(t, button(sent(t).at(-1), /Cancel/))
    expect(lastEdit(t)).toContain('Cancelled')
    expect(ruleOf(t, TEXTS[0] ?? '')).toBeDefined()

    await text(t, 'Thanks.')
    await text(t, 'Change the haiku rule after all.')
    const preview = sent(t).at(-1)
    clock = new Date(T0.getTime() + 10 * MIN)
    await press(t, button(preview, /Confirm/))
    expect(lastEdit(t)).toBe('That has expired.')
    expect(ruleOf(t, TEXTS[0] ?? '')).toBeDefined()
    expect(ruleOf(t, 'Zorbulon answers in limericks.')).toBeUndefined()
  })
})

describe('removing a rule (#290)', () => {
  it('removes a taught rule on Confirm, and switches a built-in one off instead, saying so', async () => {
    const t = await door(
      script(
        { content: [use('assistant_rules', { action: 'remove', id: '4' })] },
        { text: 'Press Confirm.' },
        { content: [use('assistant_rules', { action: 'remove', id: '1' })] },
      ),
    )
    await text(t, 'Forget the rule about humming.')
    const preview = sent(t).at(-1)
    expect(preview?.text).toBe(
      '<b>Remove rule 4</b>\nChange: remove it\n<i>Zorbulon never hums.</i>',
    )
    expect(ruleOf(t, TEXTS[1] ?? '')).toBeDefined()
    await press(t, button(preview, /Confirm/))
    expect(lastEdit(t)).toBe('✅ Rule 4 removed')
    expect(ruleOf(t, TEXTS[1] ?? '')).toBeUndefined()

    await text(t, 'Drop the first rule.')
    const builtIn = rules(t)[0]
    expect(builtIn?.from).toBe('default')
    const second = sent(t).at(-1)
    expect(second?.text).toContain('switch it off (a built-in rule is never removed)')
    await press(t, button(second, /Confirm/))
    expect(lastEdit(t)).toBe('Rule 1 is a built-in rule, so it is switched off instead.')
    expect(rules(t)[0]).toEqual({ ...builtIn, on: false })
  })
})

describe('/rules (#290)', () => {
  it('shows a switch and Remove per rule; the switch applies at once, Remove asks first', async () => {
    const t = await door()
    await text(t, '/rules')
    const list = sent(t).at(-1)
    const n = rules(t).length
    const rows = (list?.reply_markup as { inline_keyboard: { callback_data: string }[][] })
      .inline_keyboard
    expect(rows).toHaveLength(n)
    for (const b of rows.flat())
      expect(new TextEncoder().encode(b.callback_data).length).toBeLessThanOrEqual(64)
    const haiku = ruleOf(t, TEXTS[0] ?? '')
    await press(t, button(list, /^⏸ 3 Off$/), 321)
    expect(rules(t).find((r) => r.id === haiku?.id)?.on).toBe(false)
    expect(lastEdit(t)).toContain('⏸ 3.')

    await press(t, button(list, /^🗑 4 Remove$/), 321)
    const preview = sent(t).at(-1)
    expect(preview?.text).toContain('<b>Remove rule 4</b>')
    expect(ruleOf(t, TEXTS[1] ?? '')).toBeDefined()
    await press(t, button(preview, /Confirm/))
    expect(ruleOf(t, TEXTS[1] ?? '')).toBeUndefined()
  })

  it('a stale button checks the rule by its id: a removed one switches nothing', async () => {
    const t = await door()
    await text(t, '/rules')
    const list = sent(t).at(-1)
    const gone = ruleOf(t, TEXTS[2] ?? '')
    await t.assistant.store.removeRule(gone?.id ?? '')
    const before = rules(t)
    await press(t, button(list, /^⏸ 5 Off$/), 321)
    expect(sent(t).at(-1)?.text).toBe('That rule is gone. Send /rules again.')
    expect(rules(t)).toEqual(before)
  })

  it('a switch under a list longer than one message sends the list anew, and so does a refused edit', async () => {
    const t = await door()
    const long = (i: number) =>
      `Zorbulon rule ${String(i)}: ${'keep the glimmer lamp calm before the evening walk. '.repeat(2)}`.trim()
    for (let i = 1; i <= 30; i++) await t.assistant.store.addRule(long(i), 'chat')
    const edits = () => t.fakeTelegram.calls.filter((c) => c.method === 'editMessage').length
    let at = sent(t).length
    await text(t, '/rules')
    const parts = sent(t).slice(at)
    expect(parts.length).toBeGreaterThan(1)
    at = sent(t).length
    await press(t, button(parts.at(-1), /^⏸ 3 Off$/), 321)
    expect(rules(t)[2]?.on).toBe(false)
    // No edit puts the whole list into the last part: the list goes again, in its parts.
    expect(edits()).toBe(0)
    const again = sent(t).slice(at)
    expect(again.map((m) => m.text)).toHaveLength(parts.length)
    expect(again[0]?.text).toMatch(/^<b>Your rules<\/b>\n/)
    expect(again.map((m) => m.text).join('\n')).toContain('⏸ 3.')

    // A list of one message whose edit Telegram refuses still reaches the chat, once.
    for (const r of rules(t).slice(-30)) await t.assistant.store.removeRule(r.id)
    await text(t, '/rules')
    const short = sent(t).at(-1)
    t.fakeTelegram.fail('editMessage', 400, 'Bad Request: message to edit not found')
    at = sent(t).length
    await press(t, button(short, /^▶ 3 On$/), 322)
    expect(edits()).toBe(1)
    expect(rules(t)[2]?.on).toBe(true)
    const resent = sent(t).slice(at)
    expect(resent).toHaveLength(1)
    expect(resent[0]?.text).toMatch(/^<b>Your rules<\/b>\n[^]*✅ 3\./)
  })
})

describe('no tool edits or removes a rule without a Confirm (#290)', () => {
  it('calls every assistant tool with every input its schema allows, and only add, on and off apply', async () => {
    const t = await door(undefined, false)
    const before = rules(t).map((r) => ({ id: r.id, text: r.text, from: r.from }))
    const tools = t.host.actions().filter((a) => a.contract.tool)
    const strings = [
      ...before.flatMap((r) => [r.id, r.text]),
      '1',
      'Zorbulon answers in limericks.',
    ]
    let calls = 0
    for (const action of tools) {
      for (const input of inputsFor(actionSchemas(action.contract).input, strings, [1, 2])) {
        calls++
        await t.host.call(action.contract.name, input).catch(() => undefined)
      }
    }
    expect(calls).toBeGreaterThan(tools.length)
    const after = rules(t).map((r) => ({ id: r.id, text: r.text, from: r.from }))
    // Every rule is still there as it was; what was added came from `add`.
    for (const r of before) expect(after).toContainEqual(r)
    for (const r of after.filter((x) => !before.some((b) => b.id === x.id)))
      expect(r.from).toBe('chat')
    // The questions edit and remove asked are still waiting: nothing answered them.
    expect((await t.confirms.pendingForHub()).length).toBeGreaterThan(0)
  })

  it('the prompt sends change and drop to edit and remove, with the preview', async () => {
    const t = await door(undefined, false)
    const system = t.assistant.prompt().system
    expect(system).toContain('"Change the rule about …" is assistant_rules edit')
    expect(system).toContain('"forget the rule about …" is assistant_rules remove')
    expect(system).toContain("the rule changes only on the owner's press")
  })
})

type Schema = Record<string, unknown>

/** Inputs from a JSON schema: each field's values in turn, the others at their first. */
function inputsFor(schema: Schema, strings: string[], numbers: number[]): unknown[] {
  const options = (s: Schema): unknown[] => {
    if (Array.isArray(s.enum)) return s.enum as unknown[]
    if ('const' in s) return [s.const]
    if (Array.isArray(s.anyOf)) return (s.anyOf as Schema[]).flatMap(options)
    if (s.type === 'string') return strings
    if (s.type === 'number' || s.type === 'integer') return numbers
    if (s.type === 'boolean') return [true]
    if (s.type === 'array') return [options((s.items as Schema | undefined) ?? {}).slice(0, 1)]
    if (s.type === 'object') return inputsFor(s, strings, numbers)
    return [strings[0]]
  }
  if (schema.type !== 'object') return options(schema)
  const props = Object.entries((schema.properties as Record<string, Schema> | undefined) ?? {})
  const choices = props.map(([k, s]) => [k, options(s)] as const)
  const base = Object.fromEntries(choices.map(([k, o]) => [k, o[0]]))
  const out: unknown[] = [base]
  for (const [k, o] of choices) for (const v of o.slice(1)) out.push({ ...base, [k]: v })
  // Each enum value with each string too, so edit and remove get every id and text.
  for (const [k, o] of choices) {
    for (const v of o) {
      for (const [k2, o2] of choices) {
        if (k2 !== k) for (const v2 of o2) out.push({ ...base, [k]: v, [k2]: v2 })
      }
    }
  }
  return out
}
