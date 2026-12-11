// The rule builder's parts and specs (#1262): what each part makes, and Change reading a spec
// back into the parts it came from. Synthetic targets, events and keys only.
import { AutomationSpec } from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import {
  NO_CONDITIONS,
  partsOf,
  specOf,
  startsFor,
  titleOf,
  type Parts,
  type RuleTarget,
} from '../ui/rule-spec.ts'
import { targetsOf } from '../ui/rules.tsx'

const room: RuleTarget = { kind: 'room', id: '1' }
const lamp: RuleTarget = { kind: 'light', id: '7' }
const words = (topic: string) => (topic === 'example.rang' ? 'the example timer rings' : topic)
const look = (_kind: 'theme' | 'effect', id: string) => (id === 'sunrise' ? 'Sunrise' : id)
const fail = (): never => {
  throw new Error('missing')
}

const cases: [string, Parts, RuleTarget][] = [
  [
    'a routine at sunset, if dark, off after 30 minutes',
    {
      when: { kind: 'sun', sun: 'sunset', offset: -15 },
      only: { ...NO_CONDITIONS, dark: true },
      act: {
        kind: 'routine',
        on: true,
        bri: 40,
        colour: { ct: 454 },
        theme: null,
        effect: null,
        then: { kind: 'minutes', minutes: 30 },
      },
    },
    room,
  ],
  [
    'an animation on weekdays until another portal says so',
    {
      when: { kind: 'time', at: '07:00', days: ['mon', 'tue', 'wed', 'thu', 'fri'] },
      only: { ...NO_CONDITIONS, home: true, state: false },
      act: {
        kind: 'routine',
        on: true,
        bri: 100,
        colour: null,
        theme: null,
        effect: 'sunrise',
        then: { kind: 'event', topic: 'example.rang' },
      },
    },
    room,
  ],
  [
    'a signal on motion, between two times, until another event',
    {
      when: { kind: 'motion', sensor: '41' },
      only: { ...NO_CONDITIONS, between: ['23:00', '06:00'], days: ['sat', 'sun'] },
      act: {
        kind: 'signal',
        colour: { hue: 43690, sat: 254 },
        show: 'pulse',
        until: { kind: 'event', topic: 'example.rang' },
      },
    },
    lamp,
  ],
  [
    'a signal for 15 minutes when the room is turned off',
    {
      when: { kind: 'switched', on: false },
      only: NO_CONDITIONS,
      act: {
        kind: 'signal',
        colour: { ct: 233 },
        show: 'steady',
        until: { kind: 'minutes', minutes: 15 },
      },
    },
    room,
  ],
]

describe('the rule builder’s parts (#1262)', () => {
  it.each(cases)('makes a spec core accepts, and reads it back: %s', (_name, parts, target) => {
    const spec = specOf(parts, target, 'rule-example-1')
    if (spec === null) throw new Error('no spec')
    expect(AutomationSpec.safeParse(spec).success).toBe(true)
    expect(partsOf(spec, target)).toEqual(parts)
  })

  it('says a rule in words for its chip', () => {
    const [first, second, third] = cases
    if (first === undefined || second === undefined || third === undefined) throw new Error()
    expect(titleOf(first[1], words, look)).toBe('Sunset −15 min → on 40% warm white for 30 min')
    expect(titleOf(second[1], words, look)).toBe(
      '7:00 weekdays → on Sunrise until the example timer rings',
    )
    expect(titleOf(third[1], words, look)).toBe('Motion → blue pulse until the example timer rings')
  })

  it('makes the routine and signal specs a test expects, with synthetic targets', () => {
    const [first, , third] = cases
    if (first === undefined || third === undefined) throw new Error()
    expect(specOf(first[1], room, 'k')).toEqual({
      trigger: { sun: 'sunset', offsetMinutes: -15 },
      conditions: [{ sun: 'down' }],
      actions: [
        { call: 'hue.apply', input: { kind: 'room', id: '1', on: true, bri: 102, ct: 454 } },
        { wait: { minutes: 30 } },
        { call: 'hue.apply', input: { kind: 'room', id: '1', on: false } },
      ],
    })
    expect(specOf(third[1], lamp, 'rule-example-1')).toEqual({
      trigger: { event: 'hue.motion' },
      conditions: [
        { payload: 'sensorId', op: 'eq', value: '41' },
        { between: ['23:00', '06:00'] },
        { days: ['sat', 'sun'] },
      ],
      actions: [
        {
          call: 'hue.signal',
          input: {
            target: { kind: 'light', id: '7' },
            colour: { hue: 43690, sat: 254 },
            show: 'pulse',
            key: 'rule-example-1',
          },
        },
        { wait: { minutes: 720, until: { event: 'example.rang' }, onEvent: 'continue' } },
        { call: 'hue.clearSignal', input: { key: 'rule-example-1' } },
      ],
    })
  })

  it('reads a spec it did not make as nothing, so Change starts afresh', () => {
    expect(
      partsOf({ trigger: { at: '07:00' }, actions: [{ call: 'hue.paint', input: {} }] }, room),
    ).toBeNull()
    expect(
      partsOf(
        { trigger: { schedule: '0 7 * * *' }, actions: [{ call: 'hue.apply', input: {} }] },
        room,
      ),
    ).toBeNull()
  })

  it('reads a rule back as core keeps it, defaults filled, and a brightness off the percent grid', () => {
    for (const [name, parts, target] of cases) {
      const kept = AutomationSpec.parse(specOf(parts, target, 'rule-example-1'))
      expect(partsOf(kept as unknown as Record<string, unknown>, target), name).toEqual(parts)
    }
    const dim = {
      trigger: { at: '07:00' },
      actions: [{ call: 'hue.apply', input: { kind: 'room', id: '1', on: true, bri: 200 } }],
    }
    expect(partsOf(dim, room)?.act).toMatchObject({ kind: 'routine', on: true, bri: 79 })
  })

  it('holds "nobody home" only while Presence knows, and reads an older rule without it', () => {
    const parts: Parts = {
      when: { kind: 'time', at: '23:00', days: [] },
      only: { ...NO_CONDITIONS, home: false, state: true },
      act: {
        kind: 'routine',
        on: false,
        bri: 100,
        colour: null,
        theme: null,
        effect: null,
        then: { kind: 'none' },
      },
    }
    const spec = specOf(parts, room, 'k') ?? fail()
    expect(spec.conditions).toEqual([
      { check: 'presence.now', path: 'home', op: 'eq', value: false },
      { check: 'presence.now', path: 'known', op: 'eq', value: true },
      { check: 'hue.isOn', input: { kind: 'room', id: '1' }, path: 'on', op: 'eq', value: true },
    ])
    expect(AutomationSpec.safeParse(spec).success).toBe(true)
    expect(partsOf(spec, room)).toEqual(parts)
    // Saved before the known check: Change reads it, and Save adds the check.
    const older = { ...spec, conditions: [(spec.conditions as unknown[])[0]] }
    expect(partsOf(older, room)?.only.home).toBe(false)
  })

  it('reads a rule stored with all seven days as every day', () => {
    const week = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
    const stored = {
      trigger: { at: '07:00', days: week },
      conditions: [{ days: week }],
      actions: [{ call: 'hue.apply', input: { kind: 'room', id: '1', on: true, bri: 254 } }],
    }
    const parts = partsOf(stored, room) ?? fail()
    // Save writes no days for a full week, which means the same.
    expect(specOf(parts, room, 'k')).toMatchObject({ trigger: { at: '07:00' }, conditions: [] })
    // An offset of 0 is none, which Save leaves out the same way.
    const apply = {
      call: 'hue.apply',
      input: { kind: 'room', id: '1', on: true, bri: 152, ct: 454 },
    }
    const sunset = { trigger: { sun: 'sunset', offsetMinutes: 0 }, actions: [apply] }
    expect(partsOf(sunset, room)?.when).toEqual({ kind: 'sun', sun: 'sunset', offset: 0 })
  })

  it('reads as nothing a rule Save would change: another target, a step it drops, its limits', () => {
    // A rule for one light, opened under every light: Save would make it every light's.
    const lampAt7 = {
      trigger: { at: '07:00' },
      conditions: [],
      actions: [{ call: 'hue.apply', input: { kind: 'light', id: '12', on: true, bri: 254 } }],
    }
    expect(partsOf(lampAt7, { kind: 'room', id: '0' })).toBeNull()
    expect(partsOf(lampAt7, { kind: 'light', id: '12' })).not.toBeNull()
    // A room lit for a while names its room, so the rule sits under that row.
    expect(
      targetsOf({ actions: [{ call: 'hue.lightFor', input: { roomId: '3', minutes: 5 } }] }),
    ).toEqual([{ kind: 'room', id: '3' }])
    // A signal with an alert after it: Save would drop the alert.
    const signal = specOf(cases[3]?.[1] ?? fail(), room, 'rule-example-1') ?? fail()
    const actions = signal.actions as unknown[]
    expect(partsOf({ ...signal, actions: [...actions, { alert: { text: 'Done' } }] }, room)).toBe(
      null,
    )
    // Its own limits and params, which the builder doesn't show: Save would reset them.
    const sunset = specOf(cases[0]?.[1] ?? fail(), room, 'k') ?? fail()
    expect(partsOf({ ...sunset, cooldownSeconds: 900 }, room)).toBeNull()
    const dimmed = {
      trigger: { sun: 'sunset' },
      actions: [
        { call: 'hue.apply', input: { kind: 'room', id: '1', on: true, bri: { param: 'level' } } },
      ],
      params: { level: { type: 'number', label: 'Brightness', default: 100, min: 1, max: 254 } },
    }
    expect(partsOf(dimmed, room)).toBeNull()
  })

  it('offers the To-do starting points only while To-do is on, and a timer only on a room', () => {
    const ids = (topics: string[], isRoom: boolean, target = room) =>
      startsFor({ target, isRoom, topics: new Set(topics), motionSensor: null }).map((s) => s.id)
    expect(ids([], true)).toEqual(['sunset', 'bedtime', 'wake', 'timer'])
    expect(ids(['todo.timerStarted', 'todo.timerEnded'], false, lamp)).toEqual([
      'sunset',
      'bedtime',
      'focus',
      'laundry',
    ])
    for (const s of startsFor({
      target: room,
      isRoom: true,
      topics: new Set(),
      motionSensor: '41',
    })) {
      const spec = specOf(s.parts, room, 'k')
      if (spec !== null) expect(AutomationSpec.safeParse(spec).success, s.id).toBe(true)
    }
  })
})
