// #306: what stays a typed turn, and what a typed turn may run after outside text. A reply to
// Silas's own clean answer and a proposal's Edit are not outside text; a typed message after an
// outside turn runs at once only the changes its own words name. Synthetic words and portals.
import Anthropic from '@anthropic-ai/sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MEMORY_HOLD, OUTSIDE_MARK } from '../src/assistant/outside.ts'
import { MEMORY_LEAD, OUTSIDE_LEAD } from '../src/telegram/dispatch.ts'
import { always, CHAT, did, door, forget, lightsOff, script, use } from './outside-door.ts'

beforeEach(forget)

/** A voice note's turn: Claude asks for every light off, which waits for Run. */
const noteTurn = [{ content: [lightsOff()] }, { text: 'That waits for your OK.' }]

describe('a typed message after an outside turn (#306)', () => {
  it('holds a change "yes" does not name, in the list with Save', async () => {
    const d = await door(
      script(...noteTurn, { content: [lightsOff()] }, { text: 'That is on the list.' }),
      { plans: true },
    )
    await d.say('turn off every light')
    // The chat keeps the note's turn, and with it that the turn read outside text.
    expect(await d.t.assistant.thread('telegram', String(CHAT))).toHaveLength(2)

    await d.type('yes')
    expect(did.switched).toEqual([])
    expect(d.results(3)).toEqual([{ held: true, reason: MEMORY_HOLD }])
    const list = d.texts().at(-1) ?? ''
    expect(list).toContain('<b>To save</b>')
    expect(list).toContain(`<i>(${OUTSIDE_MARK})</i>`)
    expect(d.buttons().map((b) => b.text)).toEqual(['💾 Save', '✖ Cancel'])
    // The owner's Save is the OK: it runs once.
    await d.press(d.button('Save'))
    expect(did.switched).toEqual([{ room: 'all', on: false }])
  })

  it('runs the change the message names: "tick the oats" ticks the oats', async () => {
    const d = await door(
      script(...noteTurn, { content: [use('meals_tick', { item: 'Oats' })] }, { text: 'Ticked.' }),
      { plans: true },
    )
    await d.say('turn off every light')
    await d.type('tick the oats in meals')
    expect(did.ticked).toEqual(['Oats'])
    expect(d.results(3)).toEqual([{ ok: true }])
    expect(d.texts().at(-1)).toBe('Ticked.')
    expect(did.switched).toEqual([])
  })

  it('names a change as ADR-0056 does, its op aside, and asks about the rest with a Run', async () => {
    // A door with no waiting lists: what is held gets Run and Cancel. Claude asks for the oats
    // through an action that takes an op, and for rice, which the message never names.
    const d = await door(
      script(
        ...noteTurn,
        {
          content: [
            use('meals_change', { op: 'tick', item: 'Oats' }),
            use('meals_tick', { item: 'Rice' }),
          ],
        },
        { text: 'The oats are ticked; the rice waits for your OK.' },
      ),
    )
    await d.say('turn off every light')
    await d.type('tick the oats in meals')
    expect(did.ticked).toEqual(['tick Oats'])
    expect(d.results(3)).toEqual([{ ok: true }, { held: true, reason: MEMORY_HOLD }])
    expect(d.texts().at(-1)).toBe(
      `${MEMORY_LEAD}:\n• Tick a food <code>{"item":"Rice"}</code>\nRun it now?`,
    )
    expect(d.buttons().map((b) => b.text)).toEqual(['▶ Run', '✖ Cancel'])
  })

  it('runs "yes" as before in a chat with no outside turn, and again after /reset', async () => {
    const d = await door(always(lightsOff, 'Done.'), { plans: true })
    await d.type('yes')
    expect(did.switched).toEqual([{ room: 'all', on: false }])
    expect(d.texts()).toEqual(['Done.'])

    // An outside turn, then /reset: the chat forgets it, and "yes" runs as before again.
    await d.say('turn off every light')
    await d.type('/reset')
    await d.type('yes')
    expect(did.switched).toHaveLength(2)
  })
})

describe('the hold lasts the follow-up to an outside turn, not the day (#1181)', () => {
  const MIN = 60_000
  /** The clock, moved on by the test from a fixed synthetic morning. */
  const clock = () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-03-02T08:00:00Z') })
    return { wait: (ms: number) => vi.setSystemTime(Date.now() + ms) }
  }
  /**
   * The window is timed from the outside turn's start and adds the longest a turn may run: the
   * shortest limit, so 11 minutes is past it (10 min 15 s).
   */
  const quick = (d: Awaited<ReturnType<typeof door>>) =>
    d.t.assistant.store.update({ limits: { asksPerDay: 50, memoryTurns: 6, turnSeconds: 15 } })
  afterEach(() => vi.useRealTimers())

  it('runs a typed change 11 minutes after the outside turn as a typed message does', async () => {
    const c = clock()
    const d = await door(script(...noteTurn, { content: [lightsOff()] }, { text: 'Done.' }), {
      plans: true,
    })
    await quick(d)
    await d.say('turn off every light')
    c.wait(11 * MIN)
    await d.type('yes')
    expect(did.switched).toEqual([{ room: 'all', on: false }])
    expect(d.results(3)).toEqual([{ ok: true }])
    expect(d.texts().at(-1)).toBe('Done.')
  })

  it('still holds a typed "yes" 2 minutes after the outside turn', async () => {
    const c = clock()
    const d = await door(
      script(...noteTurn, { content: [lightsOff()] }, { text: 'That is on the list.' }),
      { plans: true },
    )
    await d.say('turn off every light')
    c.wait(2 * MIN)
    await d.type('yes')
    expect(did.switched).toEqual([])
    expect(d.results(3)).toEqual([{ held: true, reason: MEMORY_HOLD }])
  })

  it('runs a reply to an answer Silas wrote 11 minutes after the outside turn as typed', async () => {
    const c = clock()
    const d = await door(
      script(
        ...noteTurn,
        { text: 'The den is on. Want the lights off there?' },
        { content: [use('lights_set', { room: 'den', on: false })] },
        { text: 'Done.' },
      ),
      { plans: true },
    )
    await quick(d)
    await d.say('turn off every light')
    c.wait(11 * MIN)
    await d.type('are the lights on?')
    const n = d.texts().length - 1
    c.wait(MIN)
    await d.type('yes', { words: d.texts()[n] ?? '', id: d.idOf(n) })
    expect(did.switched).toEqual([{ room: 'den', on: false }])
    expect(d.texts().at(-1)).toBe('Done.')
  })
})

describe("a reply to one of Silas's own answers (#306)", () => {
  it('runs its change as a typed message would when the answer was a clean one', async () => {
    const d = await door(
      script(
        { text: 'The den is on. Want the lights off there?' },
        { content: [use('lights_set', { room: 'den', on: false })] },
        { text: 'Done.' },
      ),
      { plans: true },
    )
    await d.type('are the lights on?')
    await d.type('yes', { words: d.texts()[0] ?? '', id: d.idOf(0) })
    expect(did.switched).toEqual([{ room: 'den', on: false }])
    // Still shown to Silas as a quote, and no question follows.
    expect(d.turn(1)).toContain(String.raw`<outside source=\"quote\">\n> The den is on.`)
    expect(d.texts().at(-1)).toBe('Done.')
  })

  it('stays the owner’s own words on Try again after Claude could not be reached', async () => {
    let down = false
    const replies = script(
      { text: 'The den is on. Want the lights off there?' },
      { content: [use('lights_set', { room: 'den', on: false })] },
      { text: 'Done.' },
    )
    const d = await door((p, s) => {
      if (down) throw new Anthropic.APIConnectionError({ message: 'offline' })
      return replies(p, s)
    })
    await d.type('are the lights on?')
    down = true
    await d.type('yes', { words: d.texts()[0] ?? '', id: d.idOf(0) })
    expect(d.texts().at(-1)).toMatch(/^⚠️ Could not reach Claude\./)
    down = false
    await d.press(d.button('Try again'))
    expect(did.switched).toEqual([{ room: 'den', on: false }])
    expect(d.texts().at(-1)).toBe('Done.')
    expect(d.texts().join('\n')).not.toContain(OUTSIDE_LEAD)
  })

  it('holds a reply to a message core does not know as a clean answer', async () => {
    const d = await door(always(lightsOff))
    await d.type('yes', { words: 'Turn every light off?', id: 999 })
    expect(d.texts().at(-1)).toContain(OUTSIDE_LEAD)

    // The echo of a voice note, the answer of its turn and its held question are none either.
    const v = await door(always(lightsOff))
    await v.say('turn off every light')
    const [echo, answer, question] = v.texts()
    for (const [n, words] of [echo, answer, question].entries()) {
      await v.type('yes', { words: words ?? '', id: v.idOf(n) })
      expect(v.texts().at(-1)).toContain(OUTSIDE_LEAD)
    }
    expect(did.switched).toEqual([])
  })
})

describe("a proposal's Edit (#306)", () => {
  it('reaches Silas unwrapped, in a turn that runs its change at once', async () => {
    const proposal = 'Proposal #3 (rule): Den off at night\nWhy: it is left on'
    const d = await door(
      script({ content: [use('lights_set', { room: 'den', on: false })] }, { text: 'Done.' }),
      { edit: proposal },
    )
    await d.type('switch the den lights off now instead')
    expect(d.turn()).toContain(
      String.raw`[Replying to this earlier message:]\n> Proposal #3 (rule): Den off at night\n> Why: it is left on\n[The reply:]\nswitch the den lights off now instead`,
    )
    expect(d.turn()).not.toContain('<outside')
    expect(did.switched).toEqual([{ room: 'den', on: false }])
    expect(d.texts()).toEqual(['Done.'])
  })
})
