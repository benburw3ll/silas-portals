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

const room: RuleTarget = { kind: 'room', id: '1' }
const lamp: RuleTarget = { kind: 'light', id: '7' }
const words = (topic: string) => (topic === 'example.rang' ? 'the example timer rings' : topic)
const look = (_kind: 'theme' | 'effect', id: string) => (id === 'sunrise' ? 'Sunrise' : id)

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
