import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import {
  AUTOMATION_KINDS,
  AutomationAction,
  AutomationCondition,
  AutomationParam,
  AutomationSpec,
  AutomationTrigger,
  CONDITION_OPS,
  defineAutomation,
  MAX_WAIT_MINUTES,
  paramRefs,
  specNames,
  type AutomationKind,
} from './index.ts'

describe('automation specs (#109)', () => {
  it("accepts the issue's examples: a doorbell after dark, and lights off at a set time", () => {
    const doorbell = AutomationSpec.parse({
      trigger: { event: 'zorbulon.ding' },
      conditions: [{ sun: 'down' }],
      actions: [{ call: 'glowlamp.setOn', input: { lamp: { param: 'lamp' }, on: true } }],
      params: { lamp: { type: 'choice', label: 'Lamp', from: 'glowlamp.lamps' } },
    })
    expect(doorbell.params.lamp).toMatchObject({ type: 'choice', required: true })
    expect(paramRefs(doorbell)).toEqual([{ param: 'lamp', at: 'actions.0.input.lamp' }])

    const night = AutomationSpec.parse({
      trigger: { at: { param: 'when' }, days: ['mon', 'fri'] },
      conditions: [{ latest: 'glowlamp.changed', path: 'on', op: 'eq', value: true }],
      actions: [{ call: 'glowlamp.allOff' }, { alert: { text: 'The lamps went off.' } }],
      params: { when: { type: 'time', label: 'When', default: '23:00' } },
    })
    expect(night.actions[0]).toEqual({ call: 'glowlamp.allOff', input: {} })
    expect(night.conditions).toHaveLength(1)
  })

  it('refuses a second trigger, an "in" without a list and a bad time, naming the field', () => {
    const second = AutomationSpec.safeParse({
      trigger: { event: 'zorbulon.ding', schedule: '0 7 * * *' },
      actions: [{ alert: { text: 'x' } }],
    })
    expect(second.success).toBe(false)
    expect(second.error?.issues[0]?.path).toEqual(['trigger'])

    const notList = AutomationSpec.safeParse({
      trigger: { sun: 'sunset', offsetMinutes: -15 },
      conditions: [{ payload: 'level', op: 'in', value: 3 }],
      actions: [{ alert: { text: 'x' } }],
    })
    expect(notList.success).toBe(false)
    expect(notList.error?.issues[0]?.path).toEqual(['conditions', 0, 'value'])
    expect(notList.error?.issues[0]?.message).toBe('"in" takes a list')

    const unknownParam = AutomationSpec.safeParse({
      trigger: { sun: 'sunrise', offsetMinutes: { param: 'early' } },
      actions: [{ call: 'glowlamp.setOn', input: { lamp: { param: 'nope' } } }],
      params: { early: { type: 'time', label: 'Early' } },
    })
    expect(unknownParam.error?.issues.map((i) => [i.path.join('.'), i.message])).toEqual([
      ['trigger.offsetMinutes', '"early" must be a number param'],
      ['actions.0.input.lamp', 'no param "nope"'],
    ])

    expect(() =>
      defineAutomation({
        id: 'zorbulon.morning',
        title: 'Morning',
        description: 'Example Portal test.',
        spec: { trigger: { at: '25:00' }, actions: [{ alert: { text: 'x' } }] },
      }),
    ).toThrow(/trigger/)
  })

  it('defaults the rate limits and refuses them out of range (#158)', () => {
    const base = { trigger: { at: '07:00' }, actions: [{ alert: { text: 'x' } }] }
    expect(AutomationSpec.parse(base)).toMatchObject({ cooldownSeconds: 60, maxRunsPerHour: 12 })
    const out = AutomationSpec.safeParse({ ...base, cooldownSeconds: -1, maxRunsPerHour: 121 })
    expect(out.error?.issues.map((i) => i.path.join('.'))).toEqual([
      'cooldownSeconds',
      'maxRunsPerHour',
    ])
  })

  it('takes a wait between two actions, names its topic, and refuses one last, one too long or until without onEvent (ADR-0068)', () => {
    const glow = { call: 'glowlamp.setOn', input: { on: false } }
    const spec = AutomationSpec.parse({
      trigger: { event: 'zorbulon.ding' },
      actions: [
        { wait: { minutes: MAX_WAIT_MINUTES } },
        {
          wait: {
            minutes: 5,
            until: {
              event: 'zorbulon.timerEnded',
              payload: [{ path: 'level', op: 'gt', value: { param: 'least' } }],
            },
            onEvent: 'stop',
          },
        },
        glow,
      ],
      params: { least: { type: 'number', label: 'Least' } },
    })
    expect(specNames(spec).topics).toEqual([
      { name: 'zorbulon.ding', at: 'trigger.event' },
      { name: 'zorbulon.timerEnded', at: 'actions.1.wait.until.event' },
    ])
    const issues = (actions: unknown[]) =>
      AutomationSpec.safeParse({ trigger: { at: '07:00' }, actions }).error?.issues.map((i) => [
        i.path.join('.'),
        i.message,
      ])
    expect(issues([glow, { wait: { minutes: 10 } }])).toEqual([
      ['actions.1.wait', "a wait can't be the last action"],
    ])
    expect(issues([{ wait: { minutes: MAX_WAIT_MINUTES + 1 } }, glow])?.[0]?.[0]).toBe(
      'actions.0.wait.minutes',
    )
    expect(issues([{ wait: { minutes: 3, until: { event: 'zorbulon.ding' } } }, glow])).toEqual([
      ['actions.0.wait.onEvent', 'needed with "until"'],
    ])
    expect(issues([{ wait: { minutes: 3, onEvent: 'stop' } }, glow])).toEqual([
      ['actions.0.wait.until', 'needed with "onEvent"'],
    ])
  })

  it("describes every kind the schemas accept, and each description's example parses (#291)", () => {
    const keysOf = (option: z.ZodType) => Object.keys((option as z.ZodObject).shape)
    const groups: [readonly AutomationKind[], z.ZodUnion<readonly z.ZodType[]>, boolean][] = [
      [AUTOMATION_KINDS.triggers, AutomationTrigger, false],
      [AUTOMATION_KINDS.conditions, AutomationCondition, false],
      [AUTOMATION_KINDS.actions, AutomationAction, false],
      [AUTOMATION_KINDS.params, AutomationParam, true],
    ]
    for (const [kinds, union, typed] of groups) {
      // A kind is told apart by its first key, or (params) by its `type`; fields are the rest.
      const fromSchema = union.options.map((o) => {
        const keys = keysOf(o)
        const kind = typed ? String(((o as z.ZodObject).shape.type as z.ZodLiteral).value) : keys[0]
        return { kind, fields: keys.filter((k) => k !== 'type').sort() }
      })
      const described = kinds.map((k) => ({ kind: k.kind, fields: Object.keys(k.fields).sort() }))
      expect(described).toEqual(fromSchema)
      for (const k of kinds) expect(union.safeParse(k.example).success, k.kind).toBe(true)
    }
    expect(AUTOMATION_KINDS.ops).toEqual(CONDITION_OPS)
  })
})
