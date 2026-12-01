// Telegram's check-in offers the habit's products (#1361): most used first, by id, each logging
// its default size once; an old button's preset index; a product's alias alone claimed as its
// habit's check-in; the logged reply with the dose and the day; the button check-in alert's row.
// Synthetic habits and products, a fake clock, no AI.
import type { AlertButton, PluginContext } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { quitThatPlugin } from '../server/index.ts'
import { checkInPrompt } from '../server/prompt.ts'

const T0 = new Date('2026-03-04T15:00:00.000Z')

function setup() {
  const instance = quitThatPlugin()
  const db = testDb(instance.migrations)
  const f = fakeContext({ now: T0, db, owner: { timeZone: 'UTC' } })
  const command = instance.commands[0]
  if (command === undefined) throw new Error('no command')
  const act = async (name: string, input: unknown, ctx: PluginContext = f.ctx) => {
    const found = instance.actions.find((a) => a.contract.name === name)
    if (found === undefined) throw new Error(name)
    return (await found.run(found.contract.input.parse(input), ctx)) as { id: string }
  }
  const run = (arg: string) => command.run(arg, f.ctx)
  const commandsOf = async (arg: string) =>
    ((await run(arg)).buttons ?? []).map((row) => row.map((b) => b.command))
  return { f, command, act, run, commandsOf }
}

/** Habit A in mg, a limit of 400 counting the dose, and four products of one piece each. */
async function seed(act: ReturnType<typeof setup>['act']) {
  const habit = await act('quit-that.addHabit', {
    name: 'Habit A',
    amountUnit: 'mg',
    limitBy: 'amount',
    plan: { startLimit: 400 },
  })
  const ids: Record<string, number> = {}
  for (const [name, dose] of [
    ['Product A', 160],
    ['Product B', 90],
    ['Product C', 50],
    ['Product D', 20],
  ] as const) {
    const p = (await act('quit-that.addProduct', {
      habit: 'Habit A',
      name,
      sizeUnit: 'piece',
      dose,
      ...(name === 'Product C' ? { aliases: ['pc'] } : {}),
    })) as unknown as { id: number }
    ids[name] = p.id
  }
  return { habit: habit.id, ids }
}

describe("Telegram's product buttons", () => {
  it('offers the products most used first, three a row, and logs a pressed one once', async () => {
    const { act, run, commandsOf } = setup()
    const { habit, ids } = await seed(act)
    for (const p of ['Product C', 'Product C', 'Product B']) {
      await act('quit-that.log', { habit: 'Habit A', method: p })
    }
    const rows = await commandsOf(`c ${habit}`)
    const had = rows[0]?.[0] ?? ''
    const id = (name: string) => `${had} p${String(ids[name])}`
    expect(rows.slice(1, 3)).toEqual([
      [id('Product C'), id('Product B'), id('Product A')],
      [id('Product D')],
    ])
    expect((await run(id('Product B').replace('/quit ', ''))).text).toBe(
      '✅ Logged Product B 1 piece: 90 mg, your 4th today at 3:00 PM. Today: 280 of 400 mg.',
    )
    expect((await run(id('Product B').replace('/quit ', ''))).text).toBe(
      'Already logged from this check-in (had one).',
    )
  })

  it('logs an old button’s preset index as the product with that sort', async () => {
    const { act, run, commandsOf } = setup()
    const { habit } = await seed(act)
    const had = (await commandsOf(`c ${habit}`))[0]?.[0] ?? ''
    expect((await run(`${had.replace('/quit ', '')} 1`)).text).toMatch(
      /^✅ Logged Product B 1 piece: 90 mg/,
    )
  })

  it('claims a product’s alias sent alone as its habit’s check-in, that product first', async () => {
    const { command, act, run, f } = setup()
    const { habit, ids } = await seed(act)
    const claimed = await command.claim?.('PC!', f.ctx)
    expect(claimed).toBe(`c ${habit} p${String(ids['Product C'])}`)
    expect(await command.claim?.('had a pc this morning', f.ctx)).toBeNull()
    const first = (await run(claimed ?? '')).buttons?.[1]?.[0]
    expect(first?.text).toBe('Product C')
  })

  it('says the day without a limit for a habit tracked only', async () => {
    const { act, commandsOf, run } = setup()
    const b = await act('quit-that.addHabit', {
      name: 'Habit B',
      amountUnit: 'mg',
      plan: { mode: 'track' },
    })
    await act('quit-that.addProduct', {
      habit: 'Habit B',
      name: 'Product E',
      sizeUnit: 'ml',
      sizes: [{ size: 330 }],
      dose: 110,
    })
    // ✅ Having one logs the default product's default size.
    const having = (await commandsOf(`c ${b.id}`))[0]?.[0] ?? ''
    expect((await run(having.replace('/quit ', ''))).text).toBe(
      '✅ Logged Product E 330 ml: 110 mg, your 1st today at 3:00 PM. Today: 1 · 110 mg.',
    )
  })

  it('offers the same products on the button check-in alert', async () => {
    const { act, f } = setup()
    const { habit, ids } = await seed(act)
    await act('quit-that.startCheckIn', { habit })
    const buttons: AlertButton[][] = f.raised.at(-1)?.message.buttons ?? []
    const checkIn = /^wait-([0-9a-f]{12})$/.exec(buttons[0]?.[1]?.id ?? '')?.[1] ?? ''
    expect(buttons.slice(1).map((row) => row.map((b) => b.id))).toEqual([
      ['Product A', 'Product B', 'Product C'].map((n) => `had-${checkIn}-p${String(ids[n])}`),
      [`had-${checkIn}-p${String(ids['Product D'])}`],
    ])
    const press = { key: habit, button: `had-${checkIn}-p${String(ids['Product D'])}` }
    expect((await checkInPrompt.onButton(press, f.ctx)).text).toMatch(
      /^✅ Logged Product D 1 piece: 20 mg/,
    )
  })
})
