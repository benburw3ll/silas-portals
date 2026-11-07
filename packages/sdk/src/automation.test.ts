import { describe, expect, it } from 'vitest'
import { AutomationSpec, defineAutomation, paramRefs } from './index.ts'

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
})
