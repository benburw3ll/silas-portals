// A check (ADR-0088): the action a rule may ask about now, and the condition that asks it.
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { AutomationSpec, defineAction, MAX_AUTOMATION_CHECKS, specNames } from './index.ts'

const check = (more: object = {}) =>
  defineAction({
    name: 'zorbulon.hungry',
    description: 'Whether the synthetic pet still waits for its meal.',
    input: z.object({ pet: z.string() }),
    output: z.object({ hungry: z.boolean() }),
    check: true,
    ...more,
  })

describe('a check action', () => {
  it('answers only booleans, numbers and enums, any of them nullable or left out', () => {
    const output = z.object({
      hungry: z.boolean(),
      meals: z.number().int().nullable(),
      mood: z.enum(['calm', 'wild']).optional(),
    })
    expect(check({ output }).check).toBe(true)
    expect(() => check({ output: z.object({ note: z.string() }) })).toThrow(
      'Action "zorbulon.hungry" is a check: its output\'s "note" must be a boolean, a number or an enum.',
    )
    expect(() => check({ output: z.object({ pets: z.array(z.boolean()) }) })).toThrow(/"pets"/)
    expect(() => check({ output: z.object({}) })).toThrow(/at least one field/)
  })

  it('changes nothing and stays one an automation may call', () => {
    expect(() => check({ mutates: true })).toThrow(/must not change anything/)
    expect(() => check({ automatable: false })).toThrow(/must stay automatable/)
    expect(() => check({ internal: true })).toThrow(/internal/)
  })
})

describe('a check condition', () => {
  const asks = (n: number) => ({
    trigger: { at: '20:00' },
    conditions: Array.from({ length: n }, () => ({
      check: 'zorbulon.hungry',
      input: { pet: { param: 'pet' } },
      path: 'hungry',
      op: 'eq',
      value: true,
    })),
    actions: [{ call: 'zorbulon.glow', input: {} }],
    params: { pet: { type: 'choice', label: 'Pet', from: 'zorbulon.pets' } },
  })

  it('parses with its input, names its action for a default’s `uses`, and holds at most three', () => {
    const spec = AutomationSpec.parse(asks(1))
    expect(specNames(spec).actions).toContainEqual({
      name: 'zorbulon.hungry',
      at: 'conditions.0.check',
    })
    expect(AutomationSpec.safeParse(asks(MAX_AUTOMATION_CHECKS)).success).toBe(true)
    const over = AutomationSpec.safeParse(asks(MAX_AUTOMATION_CHECKS + 1))
    expect(over.success).toBe(false)
    expect(over.error?.issues.map((i) => [i.path.join('.'), i.message])).toEqual([
      [`conditions.${String(MAX_AUTOMATION_CHECKS)}.check`, 'at most 3 checks'],
    ])
  })
})
