// Quit That's button check-in (#512) end to end: the shipped automation, off until the owner
// switches it on with a switch and a habit, hears hue.buttonPressed and runs
// quit-that.startCheckIn, whose alert reaches the fake Telegram. Another button, another switch,
// or the automation off: nothing. The lights portal runs on its fake bridge. Synthetic habits.
import { describe, expect, it } from 'vitest'
import { fakeBridge, KEY } from '../../../plugins/hue/test/fake-bridge.ts'
import { huePlugin } from '../../../plugins/hue/server/index.ts'
import { quitThatPlugin } from '../../../plugins/quit-that/server/index.ts'
import { testApp, type TestApp } from './helpers.ts'

const AUTOMATION = 'quit-that.buttonCheckIn'
/** The fake bridge's dimmer switch and its motion sensor. */
const SWITCH = '11'
const MOTION = '10'

let clock = new Date('2026-03-01T11:00:00.000Z')

async function setup() {
  clock = new Date('2026-03-01T11:00:00.000Z')
  const bridge = fakeBridge()
  const quitThat = quitThatPlugin()
  const t = await testApp({
    plugins: [huePlugin({ fetch: bridge.fetch, sleep: () => Promise.resolve() }), quitThat],
    automations: true,
    now: () => clock,
  })
  await t.secrets.set('hue.bridge', JSON.stringify({ bridge: '192.0.2.10', username: KEY }))
  await t.telegramStore.update({ mode: 'on', chatId: 7 })
  const added = await t.host.call('quit-that.addHabit', { name: 'Habit A' })
  if (!added.ok) throw new Error(added.error)
  const habit = (added.output as { id: string }).id
  // The owner lets the button's check-in run without asking (it ships Ask).
  await t.masters.update(quitThat, { may: { 'quit-that.startCheckIn': 'auto' } })
  return { t, habit }
}

const press = async (t: TestApp, sensorId: string, button: number) => {
  t.bus.publish(
    'hue.buttonPressed',
    { sensorId, button, at: clock.toISOString() },
    { retain: false },
  )
  await t.automations?.idle()
  await t.delivery?.idle()
}

describe("Quit That's button check-in (#512)", () => {
  it('runs nothing while off, and refuses to switch on without a switch and a habit', async () => {
    const { t, habit } = await setup()
    await press(t, SWITCH, 1)
    expect(t.fakeTelegram.delivered).toEqual([])
    const patch = (body: unknown) =>
      t.call('PATCH', `/v1/automations/${AUTOMATION}`, { token: t.admin, body })
    expect((await patch({ on: true })).status).toBe(400)
    expect((await patch({ on: true, params: { habit } })).status).toBe(400)
    expect((await patch({ on: true, params: { sensor: SWITCH } })).status).toBe(400)
    await press(t, SWITCH, 1)
    expect(t.fakeTelegram.delivered).toEqual([])
  })

  it("sends the chosen habit's check-in for the chosen button, and nothing for another button or switch", async () => {
    const { t, habit } = await setup()
    const set = await t.call('PATCH', `/v1/automations/${AUTOMATION}`, {
      token: t.admin,
      body: { on: true, params: { sensor: SWITCH, button: 2, habit } },
    })
    expect(set.status).toBe(200)
    await press(t, SWITCH, 1)
    await press(t, MOTION, 2)
    expect(t.fakeTelegram.delivered).toEqual([])
    await press(t, SWITCH, 2)
    expect(t.fakeTelegram.delivered).toHaveLength(1)
    const [sent] = t.fakeTelegram.delivered
    expect(sent?.text).toContain('<b>Habit A</b> check-in')
    expect(JSON.stringify(sent?.reply_markup)).toContain("I'll wait")
    // A second press 10 seconds on sends nothing more (the automation's minute between runs, and
    // the alert's 30 seconds behind it); a press after the minute sends a new check-in.
    clock = new Date(clock.getTime() + 10_000)
    await press(t, SWITCH, 2)
    expect(t.fakeTelegram.delivered).toHaveLength(1)
    clock = new Date(clock.getTime() + 60_000)
    await press(t, SWITCH, 2)
    expect(t.fakeTelegram.delivered).toHaveLength(2)
  })
})
