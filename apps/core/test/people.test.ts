// The People portal on core: a message naming one of the owner's people reaches its tools
// through the terms hook, which core reads again after people.updated (#1005); and the birthday
// texts on core's nudge engine with a fake clock (#1006), as the meal reminder is tested in
// nudges-shipped.test.ts. The fake AI client and the fake Telegram only; invented people.
import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import peoplePlugin from '../../../plugins/people/server/index.ts'
import { nudges } from '../src/db/schema/core.ts'
import { examplePlugin, testApp } from './helpers.ts'

describe('People on core', () => {
  it('a message naming a person reaches the portal’s tools through its terms, as a hint (#140, #1184)', async () => {
    const t = await testApp({ plugins: [examplePlugin, peoplePlugin] })
    const ask = (chat: string, text: string) =>
      t.assistant.ask('telegram', chat, text, AbortSignal.timeout(10_000))
    // No keyword of the portal's in it, and no one by that name yet: nothing names People.
    const before = await ask('before', 'what does Quill Marrow like to drink')
    expect(before.portalReason).not.toBe('named')

    const added = await t.host.call('people.add', { name: 'Quill Marrow', nickname: 'Q' })
    expect(added.ok).toBe(true)
    expect(await ask('after', 'what does Quill Marrow like to drink')).toMatchObject({
      portals: ['people'],
      allPortals: false,
      // People reads contacts from outside: a person's name hints at it, beside the chat's portals.
      portalReason: 'hint',
    })
    // The rest are sent deferred, found by search (#1184): loaded, People's alone.
    const tools = (t.fakeAi.requests.at(-1)?.tools ?? [])
      .filter((tool) => 'input_schema' in tool && tool.defer_loading !== true)
      .map((tool) => ('name' in tool ? tool.name : ''))
    expect(tools).toContain('people_find')
    expect(tools).not.toContain('example_status')
  })
})

describe('the birthday texts (#1006)', () => {
  const DAY = '2030-06-15'
  let clock = new Date(`${DAY}T07:00:00.000Z`)
  const at = (day: string, hhmm: string) => {
    clock = new Date(`${day}T${hhmm}:00.000Z`)
  }

  const setup = async (opts: { on?: boolean } = {}) => {
    at(DAY, '07:00')
    const t = await testApp({
      plugins: [examplePlugin, peoplePlugin],
      nudges: true,
      now: () => clock,
    })
    await t.telegramStore.update({ mode: 'on', chatId: 7 })
    await t.masters.update(peoplePlugin, {
      wants: { textAt: '09:00', daysAhead: 7 },
      ...(opts.on === false ? {} : { nudges: { 'people.birthdays': { on: true } } }),
    })
    const add = async (input: object) => {
      const r = await t.host.call('people.add', input)
      if (!r.ok) throw new Error(r.error)
      return (r.output as { id: string }).id
    }
    const row = async () =>
      (await t.db.orm.select().from(nudges).where(eq(nudges.name, 'people.birthdays')))[0]
    const sent = () => t.fakeTelegram.delivered
    return { t, add, row, sent }
  }

  it('ships off: with its time set, nothing starts and nothing is sent', async () => {
    const { t, add, row, sent } = await setup({ on: false })
    await add({ name: 'Person A', birthday: { month: 6, day: 15, year: 1999 } })
    at(DAY, '09:00')
    await t.nudges?.tick()
    expect(await row()).toBeUndefined()
    expect(sent()).toEqual([])
  })

  it('sends one message at 09:00 on a birthday, with the age and the one 7 days ahead', async () => {
    const { t, add, row, sent } = await setup()
    await add({ name: 'Person A', birthday: { month: 6, day: 15, year: 1999 } })
    const b = await add({ name: 'Person B', birthday: { month: 6, day: 22 } })
    for (const [i, text] of ['a tea sampler', 'a climbing book', 'a kite'].entries()) {
      at(DAY, `07:0${String(i + 1)}`)
      expect((await t.host.call('people.note', { personId: b, text, gift: true })).ok).toBe(true)
    }
    at(DAY, '08:59')
    await t.nudges?.tick()
    expect(sent()).toEqual([])
    at(DAY, '09:00')
    await t.nudges?.tick()
    expect(await row()).toMatchObject({ day: DAY, state: 'open', step: 1 })
    expect(sent()).toHaveLength(1)
    expect(sent()[0]?.text).toBe(
      [
        '🎂 Today: Person A turns 31',
        // No job ran before 09:00, so no ideas were kept: the owner can still ask (#1127).
        'In 7 days (Sat 22 Jun): Person B. Ask Silas for gift ideas',
        '/people shows everyone coming up.',
      ].join('\n'),
    )
    expect(JSON.stringify(sent()[0])).toMatch(/Done.*Snooze.*Not today/)
    at(DAY, '12:00')
    await t.nudges?.tick()
    expect(sent()).toHaveLength(1)
  })

  it('sends nothing and records no message on a day with no birthday', async () => {
    const { t, add, row, sent } = await setup()
    await add({ name: 'Person A', birthday: { month: 6, day: 30 } })
    at(DAY, '09:00')
    await t.nudges?.tick()
    expect(await row()).toMatchObject({ state: 'ended', outcome: 'dodged' })
    expect(sent()).toEqual([])
  })
})
