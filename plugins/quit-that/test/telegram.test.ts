// /quit and its claimed messages, run as core runs them (ADR-0014), with synthetic habits.
import { MAX_BUTTON_DATA_BYTES, type CommandReply, type PluginContext } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { quitThatPlugin } from '../server/index.ts'

const T0 = new Date('2026-03-03T15:00:00.000Z')

function setup() {
  const instance = quitThatPlugin()
  const db = testDb(instance.migrations)
  const make = (now = T0, reply?: string) =>
    fakeContext({
      now,
      db,
      owner: { timeZone: 'UTC' },
      ...(reply === undefined ? {} : { reply: () => ({ text: reply }) }),
    })
  const command = instance.commands[0]
  if (command === undefined) throw new Error('no command')
  const act = async (name: string, input: unknown, ctx: PluginContext = make().ctx) => {
    const found = instance.actions.find((a) => a.contract.name === name)
    if (found === undefined) throw new Error(name)
    return (await found.run(found.contract.input.parse(input), ctx)) as { id: string }
  }
  const run = (arg: string, ctx: PluginContext = make().ctx) => command.run(arg, ctx)
  return { command, make, act, run }
}

/** Every button's command, as core will send it: "wb:" plus the command, within 64 bytes. */
function commands(reply: CommandReply): string[] {
  const all = (reply.buttons ?? []).flat().map((b) => b.command)
  for (const c of all) {
    expect(new TextEncoder().encode(`wb:${c}`).length).toBeLessThanOrEqual(MAX_BUTTON_DATA_BYTES)
  }
  return all
}

describe('/quit', () => {
  it('claims a habit’s name or alias sent alone, and nothing else', async () => {
    const { command, act, make } = setup()
    const a = await act('quit-that.addHabit', { name: 'Habit A', aliases: ['ha'] })
    const ctx = make().ctx
    const claim = (text: string) => command.claim?.(text, ctx)
    expect(await claim('habit a')).toBe(`c ${a.id}`)
    expect(await claim('  HA!! ')).toBe(`c ${a.id}`)
    expect(await claim('had a habit a today')).toBeNull()
    expect(await claim(a.id)).toBeNull()
  })

  it('checks in with where things stand, the benefits, and buttons that log once', async () => {
    const { act, run } = setup()
    const a = await act('quit-that.addHabit', { name: 'Habit A', plan: { startLimit: 3 } })
    await act('quit-that.setBenefits', {
      habit: a.id,
      benefits: [
        { afterMinutes: 30, kind: 'mental', text: 'Calmer.' },
        { afterMinutes: 240, kind: 'physical', text: 'Steadier.' },
      ],
    })
    // Half an hour ago: no fact of the habit's yet holds, so no inspiring line (#446).
    await act('quit-that.log', { habit: a.id, at: '2026-03-03T14:30:00Z' })

    const reply = await run(`c ${a.id}`)
    expect(reply.text).toBe(
      [
        '🟢 **Habit A** check-in',
        '1 of 3 today · drops to 2 on Tue, Mar 10',
        'Last: 2:30 PM (30 min ago)',
        '**Moderation:** 1 of 3 today.',
        '⏳ Wait 3h 30m to stay on pace: 2 left today across 8h of your day.',
        'Too early to tell: day 1 of 10.',
        '',
        '**If you wait:**',
        '- ✓ Already (30 min): Calmer.',
        '- In 3h 30m: Steadier.',
      ].join('\n'),
    )
    const [had, wait, fresh] = commands(reply)
    expect(had).toMatch(new RegExp(`^/quit had ${a.id} [\\w-]+$`))
    expect(wait?.replace('wait', 'had')).toBe(had)
    expect(fresh?.startsWith(`/quit fresh ${a.id} `)).toBe(true)

    const logged = await run((had ?? '').replace('/quit ', ''))
    expect(logged.text).toBe(
      "✅ Logged: your 2nd today, at 3:00 PM. 1 left under today's limit of 3.",
    )
    const [undo] = commands(logged)
    expect(undo).toMatch(/^\/quit undo \d+$/)
    expect((await run((wait ?? '').replace('/quit ', ''))).text).toBe(
      'Already logged from this check-in (had one).',
    )
    expect((await run((undo ?? '').replace('/quit ', ''))).text).toBe('↩ Undone.')
  })

  it('logs a wait, and says when a habit is over its limit', async () => {
    const { act, run, make } = setup()
    const a = await act('quit-that.addHabit', { name: 'Habit A', plan: { startLimit: 1 } })
    await act('quit-that.log', { habit: a.id, at: '2026-03-03T10:00:00Z' })
    const check = await run(`c ${a.id}`)
    expect(check.text.split('\n')[0]).toBe('🛑 **Habit A** check-in')
    expect(check.text).toContain(
      "**Excessive:** You're at today's limit of 1: one more goes over.\n📈 One more makes today 2, 1 over today's limit of 1.",
    )
    // No benefits saved, but a line from the habit's own numbers (#446).
    expect(check.text).toContain(
      '**If you wait:**\nYour longest gap this week was 5h. Every wait like that adds up.',
    )
    const [, wait] = commands(check)
    expect((await run((wait ?? '').replace('/quit ', ''), make().ctx)).text).toBe(
      "⏳ Waited out. That's 1 urge waited out today. 5h since your last one, and counting.",
    )
    await act('quit-that.log', { habit: a.id })
    const over = await run(`c ${a.id}`)
    expect(over.text).toContain("**Excessive:** 1 over today's limit of 1.")
    expect(over.text).toContain('Urges waited out today: 1')
  })

  it('shows a fresh take instead of the benefits when the habit’s switch is on', async () => {
    const { act, run, make } = setup()
    const a = await act('quit-that.addHabit', { name: 'Habit A' })
    await act('quit-that.updateHabit', { habit: a.id, freshAi: true })
    const f = make(T0, 'Hold on a little longer.')
    const reply = await run(`c ${a.id}`, f.ctx)
    expect(reply.text).toContain('\n\n✨ Hold on a little longer.')
    expect(f.asked).toHaveLength(1)
    expect(commands(reply).some((c) => c.startsWith('/quit fresh'))).toBe(false)
  })

  it('offers a row of presets only for a habit that has them, each logging once', async () => {
    const { act, run } = setup()
    const a = await act('quit-that.addHabit', { name: 'Habit A', plan: { startLimit: 3 } })
    expect(commands(await run(`c ${a.id}`)).filter((c) => / p?\d+$/.test(c))).toEqual([])
    const b = await act('quit-that.addHabit', {
      name: 'Habit B',
      plan: { startLimit: 5 },
      presets: [
        { name: 'Zorb', amount: 1 },
        { name: 'Grand Zorb', amount: 2.5 },
      ],
      limitBy: 'amount',
      amountUnit: 'zu',
    })
    const reply = await run(`c ${b.id}`)
    expect(reply.buttons?.[1]?.map((button) => button.text)).toEqual(['Zorb', 'Grand Zorb'])
    const [had = '', , zorb = '', grand = ''] = commands(reply)
    // Products by id (#1361), never by name; the reply names the product, its size and dose.
    expect([zorb, grand]).toEqual([`${had} p1`, `${had} p2`])
    expect((await run(grand.replace('/quit ', ''))).text).toBe(
      '✅ Logged Grand Zorb 1 piece: 2.5 zu, your 1st today at 3:00 PM. Today: 2.5 of 5 zu.',
    )
    expect((await run(zorb.replace('/quit ', ''))).text).toBe(
      'Already logged from this check-in (had one).',
    )
    // An index with no preset behind it logs nothing.
    const next = commands(await run(`c ${b.id}`))[0] ?? ''
    expect((await run(`${next.replace('/quit ', '')} 4`)).text).toBe(
      "That preset isn't there any more.",
    )
    expect((await run(`c ${b.id}`)).text).toContain('2.5 of 5 zu today')
  })

  it('lists the habits as buttons, by name too', async () => {
    const { act, run } = setup()
    expect((await run('')).text).toBe('No habits yet. Add one in the Quit That widget.')
    const a = await act('quit-that.addHabit', { name: 'Habit A', plan: { startLimit: 2 } })
    const b = await act('quit-that.addHabit', { name: 'Habit B' })
    const list = await run('')
    expect(list.text).toBe(
      [
        '**Quit That**: tap one to check in.',
        '- Habit A: 0 of 2 today · drops to 1 on Tue, Mar 10',
        '- Habit B: 0 today · measuring, day 1 of 7 · plan starts Tue, Mar 10',
      ].join('\n'),
    )
    expect(commands(list)).toEqual([`/quit c ${a.id}`, `/quit c ${b.id}`])
    expect((await run('habit b')).text.split('\n')[0]).toBe('📏 **Habit B** check-in')
    expect((await run('nothing')).text.split('\n')[0]).toBe(
      'No habit called "nothing". **Quit That**: tap one to check in.',
    )
    expect((await run('c 0000ffff')).text).toBe("That habit isn't tracked any more.")
  })
})
