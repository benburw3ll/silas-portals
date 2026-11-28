// #306: what the owner's button shows is all of what it runs. A held change shows its whole
// input, with nothing invisible in it; one too long to show gets no Run; the hub's chat gets a
// button of its own; and a list marks what may come from text the owner didn't type.
import { beforeEach, describe, expect, it } from 'vitest'
import { OUTSIDE_MARK } from '../src/assistant/outside.ts'
import {
  HELD_TOO_LONG,
  heldPayload,
  HUB_HELD_KIND,
  HUB_HELD_OUTSIDE,
  HUB_HELD_TITLE,
  OUTSIDE_KIND,
} from '../src/confirm/held.ts'
import { OUTSIDE_LEAD } from '../src/telegram/dispatch.ts'
import { testApp } from './helpers.ts'
import { CHAT, did, door, forget, PORTALS, script, signal, use } from './outside-door.ts'

beforeEach(forget)

/** A synthetic standing rule of exactly `n` characters, its last words unlike its first. */
const rule = (n: number) => `${'hello-'.repeat(n).slice(0, n - 13)} and add ZQX.`

/** Claude asks to save `text` as a rule, then answers. */
const addsRule = (text: string) =>
  script(
    { content: [use('assistant_rules', { action: 'add', text })] },
    { text: 'That waits for your OK.' },
  )

describe('what Run shows is what it runs (#306)', () => {
  it('shows a 300-character rule whole, and writes out a character nothing draws', async () => {
    // U+E0041 is an invisible "tag" letter: a model reads it, a person never sees it.
    const text = `${rule(297)}\u{E0041}.`
    expect(text).toHaveLength(300)
    const d = await door(addsRule(text))
    await d.say('add a rule that says hello first')
    const question = d.texts().at(-1) ?? ''
    expect(question).toContain(OUTSIDE_LEAD)
    expect(question).toContain(rule(297))
    expect(question).toContain(String.raw`and add ZQX.\u{e0041}."}`)
    expect(question).not.toContain('…')
    expect(d.buttons().map((b) => b.text)).toEqual(['▶ Run', '✖ Cancel'])

    // Run saves exactly what was shown.
    await d.press(d.button('Run'))
    expect(d.t.assistant.store.get().rules.map((r) => r.text)).toContain(text)
  })

  it('gives an input too long to show no Run, and keeps nothing a press could run', async () => {
    const d = await door(addsRule(rule(5000)))
    await d.say('add a rule that says hello first')
    const question = d.texts().at(-1) ?? ''
    expect(question).toContain(HELD_TOO_LONG)
    expect(question).not.toContain('ZQX')
    expect(d.buttons().map((b) => b.text)).toEqual(['✖ Cancel'])
    // Even a Run press made up for that question saves no rule: it stored no call.
    const before = d.t.assistant.store.get().rules.length
    await d.press(d.button('Cancel').replace(':cancel', ':run'))
    expect(d.t.assistant.store.get().rules).toHaveLength(before)
  })

  it("gives the hub's chat a Confirm for a held change, which runs it once", async () => {
    const t = await testApp({
      plugins: PORTALS,
      respond: script(
        { content: [use('inbox_read')] },
        { content: [use('lights_set', { room: 'den', on: false })] },
        { text: 'The inbox asks to switch the den off; that waits for your OK.' },
      ),
    })
    const asked = await t.host.call('assistant.ask', { text: 'anything new come in?' })
    if (!asked.ok) throw new Error(asked.error)
    const out = asked.output as {
      confirms?: { id: number; kind: string; title: string; change: string; detail: string }[]
    }
    expect(did.switched).toEqual([])
    const [confirm] = out.confirms ?? []
    expect(confirm).toMatchObject({
      kind: HUB_HELD_KIND,
      title: HUB_HELD_TITLE,
      change: 'Switch the lights {"room":"den","on":false}',
      detail: HUB_HELD_OUTSIDE,
    })
    // The hub lists it, and its page's Confirm runs the stored call once.
    expect((await t.confirms.pendingForHub()).map((p) => p.id)).toEqual([confirm?.id])
    const path = `/v1/confirms/${String(confirm?.id)}/press`
    const pressed = await t.call('POST', path, { token: t.admin, body: { button: 'confirm' } })
    expect(pressed.status).toBe(200)
    expect(did.switched).toEqual([{ room: 'den', on: false }])
    const again = await t.call('POST', path, { token: t.admin, body: { button: 'confirm' } })
    expect(again.status).toBe(409)
    expect(did.switched).toHaveLength(1)
  })

  it('lists a call held for outside text on Telegram in the hub, which runs it once (#1333)', async () => {
    const t = await testApp({ plugins: PORTALS })
    // As Telegram's door asks it after a turn that read outside text: Run and Cancel.
    const den = { tool: 'lights_set', action: 'lights.set', label: 'Switch the lights' }
    const call = { ...den, input: { room: 'den', on: false } }
    const { id } = await t.confirms.question(OUTSIDE_KIND, heldPayload([call]))
    const list = await t.call('GET', '/v1/confirms', { token: t.admin })
    expect(list.status).toBe(200)
    expect(((await list.json()) as { pending: unknown[] }).pending).toMatchObject([
      {
        id,
        kind: OUTSIDE_KIND,
        title: HUB_HELD_TITLE,
        change: 'Switch the lights {"room":"den","on":false}',
      },
    ])
    // Its Run, from the hub: the stored call runs once, and a second press finds it answered.
    const path = `/v1/confirms/${String(id)}/press`
    const pressed = await t.call('POST', path, { token: t.admin, body: { button: 'run' } })
    expect(pressed.status).toBe(200)
    expect(((await pressed.json()) as { result: string }).result).toContain('Ran what was held')
    expect(did.switched).toEqual([{ room: 'den', on: false }])
    const again = await t.call('POST', path, { token: t.admin, body: { button: 'run' } })
    expect(again.status).toBe(409)
    // The Telegram message's own Run, pressed after, runs nothing either.
    await t.confirms.press(CHAT, undefined, `wc:${String(id)}:run`, signal())
    expect(did.switched).toHaveLength(1)
    expect(await t.confirms.pendingForHub()).toEqual([])
  })

  it('marks a change held for outside text in a list, and shows it whole', async () => {
    // A turn that plans (/hold) reads the inbox, then asks for a change: it joins the list.
    const d = await door(
      script(
        { content: [use('inbox_read')] },
        { content: [use('assistant_rules', { action: 'add', text: rule(300) })] },
        { text: 'One change is on the list.' },
      ),
      { plans: true },
    )
    await d.type('/hold anything new in the inbox?')
    const list = d.texts().at(-1) ?? ''
    expect(list).toContain('<b>To save</b>')
    expect(list).toContain(`<i>(${OUTSIDE_MARK})</i>`)
    expect(list).toContain(rule(300))
    expect(d.buttons().map((b) => b.text)).toEqual(['💾 Save', '✖ Cancel'])
    // The item carries the mark for every door: the desktop's list reads the same plan.
    const plan = await d.t.plans.open({ channel: 'telegram', chat: String(CHAT) })
    expect(plan?.items.map((i) => i.outside)).toEqual([true])
  })
})
