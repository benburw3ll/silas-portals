// An automation waiting for Save, in words (#1351): When, Only if and Then lines with every value
// shown, a choice by its label from its own list, a wait in hours, and any part the words don't
// hold kept as its JSON line. Core's words, from the spec and the contracts alone; no AI. A
// synthetic portal, a fake clock and invented words only.
import {
  AutomationSpec,
  defineAction,
  defineEvent,
  defineManifest,
  defineMaster,
  definePlugin,
  EventId,
  implement,
  SDK_API_VERSION,
} from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  previewOf,
  readChoices,
  type AutomationChanges,
} from '../src/assistant/automation-change.ts'
import { duration, partLines } from '../src/automations/summary.ts'
import { aiUsage } from '../src/db/schema/core.ts'
import { silentLogger, testApp } from './helpers.ts'

const switched = defineEvent({
  topic: 'zorbulon.switched',
  label: "a synthetic room's glow goes on or off",
  description: 'Sent when a synthetic room goes from dark to lit or back. Carries its id.',
  payload: z.object({ roomId: EventId, on: z.boolean() }),
  retain: false,
})
const rooms = defineAction({
  name: 'zorbulon.rooms',
  label: 'List the rooms',
  description: 'The synthetic rooms, as choices for an automation’s room setting.',
  input: z.object({}),
  output: z.object({ choices: z.array(z.object({ id: z.string(), label: z.string() })) }),
  tool: false,
})
const glow = defineAction({
  name: 'zorbulon.glow',
  label: 'Set the glow',
  description: 'Sets a synthetic room’s glow on or off.',
  input: z.object({
    target: z.string(),
    power: z.enum(['on', 'off']),
    shade: z.object({ hue: z.number() }).optional(),
  }),
  output: z.object({ ok: z.boolean() }),
  mutates: true,
})
const zorbulon = definePlugin({
  manifest: defineManifest({
    id: 'zorbulon',
    name: 'Example Glow',
    version: '0.0.0',
    description: 'A synthetic portal.',
    apiVersion: SDK_API_VERSION,
    master: defineMaster({ may: { 'zorbulon.glow': 'ask' } }),
  }),
  events: [switched],
  actions: [
    implement(rooms, () => ({ choices: [{ id: 'r7', label: 'Example Room' }] })),
    implement(glow, () => ({ ok: true })),
  ],
})

const clock = new Date('2030-03-20T12:00:00.000Z')

/** A room's glow off once it has been on for two hours, unless it goes off first. */
const offAfter = (call: Record<string, unknown> = { target: 'Example Room', power: 'off' }) => ({
  trigger: { event: 'zorbulon.switched' },
  conditions: [
    { payload: 'roomId', op: 'eq', value: { param: 'room' } },
    { payload: 'on', op: 'eq', value: true },
  ],
  actions: [
    {
      wait: {
        minutes: 120,
        until: {
          event: 'zorbulon.switched',
          payload: [
            { path: 'roomId', op: 'eq', value: { param: 'room' } },
            { path: 'on', op: 'eq', value: false },
          ],
        },
        onEvent: 'stop',
      },
    },
    { call: 'zorbulon.glow', input: call },
  ],
  params: { room: { type: 'choice', label: 'Room', from: 'zorbulon.rooms', default: 'r7' } },
})

const app = async () => {
  const t = await testApp({ plugins: [zorbulon], now: () => clock, automations: true })
  const deps: AutomationChanges = {
    engine: () => t.automations,
    mayFor: (name) => t.host.mayFor(name),
    clock: (at) => at.toISOString(),
    log: silentLogger(),
    choices: (action) => readChoices(t.host, action),
    portalName: (id) => (id === 'zorbulon' ? 'Example Glow' : id),
  }
  return { t, deps }
}

describe('partLines (#1351)', () => {
  it('reads When, Only if and Then in words, a choice by its label and a wait in hours', async () => {
    const { t, deps } = await app()
    const preview = await previewOf(deps, offAfter())
    expect(preview.problems).toEqual([])
    expect(preview.parts).toEqual([
      "When: a synthetic room's glow goes on or off",
      'Only if: room id is Example Room · on is yes',
      "Then: wait 2 hours, unless a synthetic room's glow goes on or off (room id is Example Room · on is no) first",
      'Then: set the glow: target Example Room · power off',
    ])
    // An event trigger has no next run to name; the need reads in words, with no command line.
    expect(preview.notes.some((n) => n.startsWith('Next run'))).toBe(false)
    expect(preview.notes.at(-1)).toBe(
      `Saved switched off until you switch on "Runs without asking" for it on the hub's Automations page.`,
    )
    expect(preview.notes.join(' ')).not.toContain('masters set')
    // Silas is still told the step itself.
    expect(preview.needs[0]?.step).toContain('switch on "Runs without asking" for this automation')
    // One way only (#1352): never the portal's Auto, on the card or in the step.
    expect([...preview.notes, preview.needs[0]?.step].join(' ')).not.toMatch(/to Auto|masters/)
    // The self-trigger note in the owner's words; Silas's dry run keeps the field path.
    expect(preview.notes).toContain(
      'Note: it reacts to Example Glow and also changes Example Glow, so it could set itself off.',
    )
    expect(preview.notes.join(' ')).not.toContain('actions.1.call')
    expect(preview.dryRun).toContain('actions.1.call')

    // A time trigger keeps its next run, read on the fake clock.
    const timed = await previewOf(deps, {
      ...offAfter(),
      trigger: { at: '13:30' },
      conditions: [],
      actions: [{ call: 'zorbulon.glow', input: { target: 'Example Room', power: 'on' } }],
    })
    expect(timed.parts[0]).toBe('When: at 13:30')
    expect(timed.notes[0]).toMatch(/^Next run: 2030-03-2\dT\d\d:\d\d:00\.000Z$/)

    // No AI anywhere in it.
    expect(await t.db.orm.select().from(aiUsage)).toEqual([])
  })

  it('keeps the JSON line of a part whose values the words don’t hold, and only then', async () => {
    const { t } = await app()
    const targets = t.automations?.targets
    if (targets === undefined) throw new Error('no engine')
    const values = { room: 'r7' }
    const whole = partLines(AutomationSpec.parse(offAfter()), targets, { values })
    expect(whole.filter((l) => /^(When: \{|If: \{|Do: |Params: )/.test(l))).toEqual([])
    // With no label read, the choice shows its id: still every value said.
    expect(whole[1]).toBe('Only if: room id is r7 · on is yes')

    // A nested input has no words: its call's JSON line follows its Then line, whole.
    const call = { target: 'Example Room', power: 'on', shade: { hue: 12 } }
    const nested = partLines(AutomationSpec.parse(offAfter(call)), targets, { values })
    const at = nested.indexOf('Then: set the glow: target Example Room · power on')
    expect(at).toBeGreaterThan(0)
    expect(nested[at + 1]).toBe(`Do: zorbulon.glow ${JSON.stringify(call)}`)
    expect(nested.filter((l) => l.startsWith('Do: '))).toHaveLength(1)

    // A param no part names still shows its value: in the params' JSON line.
    const spare = AutomationSpec.parse({
      ...offAfter(),
      params: { ...offAfter().params, spare: { type: 'number', label: 'Spare', default: 4 } },
    })
    const params = partLines(spare, targets, { values: { ...values, spare: 4 } })
    expect(params.at(-1)).toBe(`Params: ${JSON.stringify(spare.params)}`)
  })

  it('shows a param only a nested input names, and an empty text or list, in the lines', async () => {
    const { t } = await app()
    const targets = t.automations?.targets
    if (targets === undefined) throw new Error('no engine')
    // The param sits only in nested JSON, whose line holds just its name: its value comes back
    // in the params' line, and the owner's own value beside it when it isn't the default.
    const nested = AutomationSpec.parse({
      ...offAfter({ target: 'Example Room', power: 'on', shade: { hue: { param: 'tone' } } }),
      params: { ...offAfter().params, tone: { type: 'number', label: 'Tone', default: 9 } },
    })
    const shipped = partLines(nested, targets, { values: { room: 'r7', tone: 9 } })
    expect(shipped).toContain(`Params: ${JSON.stringify(nested.params)}`)
    expect(shipped.some((l) => l.startsWith('Values: '))).toBe(false)
    const owned = partLines(nested, targets, { values: { room: 'r7', tone: 5 } })
    expect(owned.at(-1)).toBe('Values: {"tone":5}')

    // An empty text and an empty list are said, so the part still holds every value.
    const empty = AutomationSpec.parse(offAfter({ target: '', power: 'on', lights: [] }))
    const lines = partLines(empty, targets, { values: { room: 'r7' } })
    expect(lines).toContain('Then: set the glow: target "" · power on · lights none')
    expect(lines.filter((l) => l.startsWith('Do: '))).toEqual([])
  })

  it('reads a change with the values its Save runs with: the owner’s kept ones', async () => {
    const { t, deps } = await app()
    // The owner's own, with a room of their own picked over the default.
    const mine = await t.automations?.create({
      slug: 'mine',
      title: 'Room off',
      spec: offAfter(),
      params: { room: 'r8' },
      source: 'owner',
    })
    const fresh = await previewOf(deps, offAfter())
    expect(fresh.parts[1]).toBe('Only if: room id is Example Room · on is yes')
    const change = await previewOf(deps, offAfter(), { replaces: 'core.mine' })
    expect(change.parts[1]).toBe('Only if: room id is r8 · on is yes')

    // The hub's question for the same change reads the same kept value.
    const asked = await t.host.call('assistant.automations', {
      action: 'save',
      title: 'Room off later',
      spec: JSON.stringify(offAfter()),
      replaces: mine?.n,
    })
    expect(asked.ok).toBe(true)
    const [question] = await t.confirms.pendingForHub()
    expect(question?.change).toContain('room id is r8')
    expect(question?.change).not.toContain('room id is Example Room')
  })

  it('reads minutes as hours and minutes', () => {
    expect([45, 60, 90, 120, 150].map(duration)).toEqual([
      '45 minutes',
      '1 hour',
      '1 hour 30 minutes',
      '2 hours',
      '2 hours 30 minutes',
    ])
  })
})
