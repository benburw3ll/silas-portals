// A button's check-in (#512): quit-that.startCheckIn raises the check-in alert for the habit, with
// /quit's decisions and no fresh take; a press of its buttons logs through the same code as /quit's,
// once per check-in; quit-that.habitChoices lists the active habits. No automation ships (#1495):
// the owner makes one by asking Silas. Synthetic habits only ("Habit A").
import type { AlertButton, PluginContext, PluginLogger } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { manifest } from '../manifest.ts'
import { quitThatPlugin } from '../server/index.ts'
import { checkInPrompt } from '../server/prompt.ts'

const T0 = new Date('2026-03-03T15:00:00.000Z')

function setup() {
  const instance = quitThatPlugin()
  const db = testDb(instance.migrations)
  const logged: string[] = []
  const log: PluginLogger = {
    debug: (a: unknown, b?: unknown) => logged.push(`${JSON.stringify(a)} ${String(b)}`),
    info: (a: unknown, b?: unknown) => logged.push(`${JSON.stringify(a)} ${String(b)}`),
    warn: (a: unknown, b?: unknown) => logged.push(`${JSON.stringify(a)} ${String(b)}`),
    error: (a: unknown, b?: unknown) => logged.push(`${JSON.stringify(a)} ${String(b)}`),
  }
  const home = fakeContext({ now: T0, db, owner: { timeZone: 'UTC' }, log })
  const act = async (name: string, input: unknown, ctx: PluginContext = home.ctx) => {
    const found = instance.actions.find((a) => a.contract.name === name)
    if (found === undefined) throw new Error(name)
    return (await found.run(found.contract.input.parse(input), ctx)) as Record<string, unknown>
  }
  const entries = async (id: string) =>
    (
      (await act('quit-that.history', { habit: id })) as {
        habits: { waited: number; had: number }[]
      }
    ).habits[0]
  return { instance, home, act, entries, logged }
}

const ids = (buttons: AlertButton[][] | undefined) => (buttons ?? []).flat().map((b) => b.id)

describe('a button check-in', () => {
  it("raises the habit's check-in alert, keyed by its id, with /quit's decisions and no fresh take", async () => {
    const { home, act } = setup()
    const a = await act('quit-that.addHabit', { name: 'Habit A', plan: { startLimit: 3 } })
    await act('quit-that.updateHabit', {
      habit: a.id,
      freshAi: true,
      presets: [{ name: 'Small', amount: 1 }],
    })
    expect(await act('quit-that.startCheckIn', { habit: a.id })).toEqual({
      habitId: a.id,
      status: 'sent',
    })
    const [raised] = home.raised
    expect(raised).toMatchObject({ alert: checkInPrompt.name, key: a.id })
    expect(raised?.message.text).toContain('**Habit A** check-in')
    const buttons = raised?.message.buttons
    expect(buttons?.map((row) => row.map((b) => b.text))).toEqual([
      ['✅ Having one', "⏳ I'll wait"],
      ['Small'],
    ])
    const checkIn = /^wait-([0-9a-f]{12})$/.exec(ids(buttons)[1] ?? '')?.[1]
    // A product's button carries its id (#1361).
    expect(ids(buttons)).toEqual([`had-${checkIn}`, `wait-${checkIn}`, `had-${checkIn}-p1`])
    // The habit's fresh-take switch asks no AI here.
    expect(home.asked).toEqual([])
    await expect(act('quit-that.startCheckIn', { habit: '0000beef' })).rejects.toMatchObject({
      code: 'unknown_habit',
    })
  })

  it('logs one "waited" for a press of "I\'ll wait", and nothing more for a second press', async () => {
    const { home, act, entries, logged } = setup()
    const a = await act('quit-that.addHabit', { name: 'Habit A' })
    const id = String(a.id)
    await act('quit-that.startCheckIn', { habit: id })
    const wait = ids(home.raised[0]?.message.buttons)[1] ?? ''
    const first = await checkInPrompt.onButton({ key: id, button: wait }, home.ctx)
    expect(first).toMatchObject({ resolve: true })
    expect(first.text).toMatch(/^⏳ Waited out\. That's 1 urge waited out today\./)
    const second = await checkInPrompt.onButton({ key: id, button: wait }, home.ctx)
    expect(second.text).toBe('Already logged from this check-in (waited).')
    // "Having one" on the same check-in logs nothing either.
    const had = ids(home.raised[0]?.message.buttons)[0] ?? ''
    expect((await checkInPrompt.onButton({ key: id, button: had }, home.ctx)).text).toBe(
      'Already logged from this check-in (waited).',
    )
    expect(await entries(id)).toMatchObject({ waited: 1, had: 0 })
    expect(logged.join('\n')).not.toContain('Habit A')
  })

  it('logs a preset as a use, and a new check-in may log again after the first was answered', async () => {
    const { home, act, entries } = setup()
    const a = await act('quit-that.addHabit', {
      name: 'Habit A',
      presets: [{ name: 'Small', amount: 1 }],
    })
    const id = String(a.id)
    await act('quit-that.startCheckIn', { habit: id })
    const preset = ids(home.raised[0]?.message.buttons)[2] ?? ''
    expect((await checkInPrompt.onButton({ key: id, button: preset }, home.ctx)).text).toMatch(
      /^✅ Logged Small 1 piece, your 1st today/,
    )
    // A later check-in closes the open one and sends a new one (the alert's cooldown in core holds
    // back a second within 30 seconds).
    await act('quit-that.startCheckIn', { habit: id })
    expect(home.raised.map((r) => r.status)).toEqual(['sent', 'sent'])
    const wait = ids(home.raised[1]?.message.buttons)[1] ?? ''
    await checkInPrompt.onButton({ key: id, button: wait }, home.ctx)
    expect(await entries(id)).toMatchObject({ waited: 1, had: 1 })
    expect((await checkInPrompt.onButton({ key: 'ffffffff', button: wait }, home.ctx)).text).toBe(
      "That habit isn't tracked any more.",
    )
  })

  it('lists the active habits as choices', async () => {
    const { act } = setup()
    const a = await act('quit-that.addHabit', { name: 'Habit A' })
    const b = await act('quit-that.addHabit', { name: 'Habit B' })
    await act('quit-that.archiveHabit', { habit: b.id })
    expect(await act('quit-that.habitChoices', {})).toEqual({
      choices: [{ id: a.id, label: 'Habit A' }],
    })
  })

  it('ships no automation and hears nothing of the lights portal; its check-in write ships Ask', () => {
    const { instance } = setup()
    expect(instance.automations).toEqual([])
    expect([...(manifest.listens ?? []), ...(manifest.uses ?? [])]).toEqual([])
    // A write that ships Ask: an automation's step waits for the owner's OK until it's Auto.
    expect(manifest.master?.may?.['quit-that.startCheckIn']).toBeUndefined()
  })
})
