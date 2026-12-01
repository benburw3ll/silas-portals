// Quit That's confirm alert (#1360, #1363) pressed through core's own alert service: core holds an
// alert while its button runs, so a press must answer at once (never by resolving its own alert,
// which waited for the button's timeout), and log once however often it's pressed. Synthetic
// habit and product, the fake Telegram.
import { describe, expect, it } from 'vitest'
import { quitThatPlugin } from '../../../plugins/quit-that/server/index.ts'
import { testApp, type TestApp } from './helpers.ts'

const CHAT = 7

async function setup() {
  const t = await testApp({ plugins: [quitThatPlugin()] })
  await t.telegramStore.update({ mode: 'on', chatId: CHAT })
  const call = async (name: string, input: unknown) => {
    const out = await t.host.call(name, input)
    if (!out.ok) throw new Error(`${name}: ${out.error}`)
    return out.output as Record<string, unknown>
  }
  await call('quit-that.addHabit', { name: 'Habit A', amountUnit: 'mg' })
  await call('quit-that.addProduct', {
    habit: 'Habit A',
    name: 'Product A',
    sizeUnit: 'ml',
    sizes: [{ size: 500 }],
    dose: 160,
  })
  return { t, call }
}

/** The callback data of the last message's button that starts with `verb`. */
function buttonOf(t: TestApp, verb: string): string {
  const markup = t.fakeTelegram.delivered.at(-1)?.reply_markup as
    { inline_keyboard: { callback_data?: string }[][] } | undefined
  const data = markup?.inline_keyboard
    .flat()
    .map((b) => b.callback_data ?? '')
    .find((d) => d.includes(`:${verb}-`))
  if (data === undefined) throw new Error(`no ${verb} button`)
  return data
}

/** A press, as Telegram's callback brings it, and how long core took to answer it. */
async function timedPress(t: TestApp, data: string): Promise<number> {
  const t0 = performance.now()
  await t.alerts.press(CHAT, undefined, data, new AbortController().signal)
  return performance.now() - t0
}

const uses = async (call: (name: string, input: unknown) => Promise<Record<string, unknown>>) =>
  ((await call('quit-that.history', { habit: 'Habit A' })) as { habits: { had: number }[] })
    .habits[0]?.had

describe("Quit That's confirm alert through core", () => {
  it('answers Log it and Cancel at once, and logs once however often Log it is pressed', async () => {
    const { t, call } = await setup()
    const asked = await call('quit-that.logDose', { product: 'Product A', size: 750 })
    expect(asked).toMatchObject({ status: 'confirm', dose: 240 })
    const log = buttonOf(t, 'log')
    expect(await timedPress(t, log)).toBeLessThan(2_000)
    expect(await timedPress(t, log)).toBeLessThan(2_000)
    expect(await uses(call)).toBe(1)

    await call('quit-that.logDose', { product: 'Product A', size: 1000 })
    expect(await timedPress(t, buttonOf(t, 'cancel'))).toBeLessThan(2_000)
    expect(await uses(call)).toBe(1)
  })
})
