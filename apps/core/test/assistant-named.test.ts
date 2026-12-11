// ADR-0056: whether the owner's own words name a call's input, so a plain Telegram message runs a
// later change of the same action on what it names. Invented foods only.
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { callShape, deletesByOp, namedBy, switchKeys } from '../src/assistant/named.ts'

const by = (message: string, input: unknown) => namedBy(message, input)

describe('namedBy (ADR-0056)', () => {
  it('names a number with its unit or a bracket touching it (#1182)', () => {
    expect(by('82kg today for weight', { kg: 82 })).toBe(true)
    expect(by('82.5kg this morning', { kg: 82.5 })).toBe(true)
    expect(by('82 kg', { kg: 82 })).toBe(true)
    expect(by('weighed in (82)', { kg: 82 })).toBe(true)
    expect(by('weight 82, then the oats', { kg: 82 })).toBe(true)
    expect(by('82.50 on the scale', { kg: 82.5 })).toBe(true)
  })

  it('never names a number inside a longer one (#1182)', () => {
    expect(by('182kg', { kg: 82 })).toBe(false)
    expect(by('8.2', { kg: 82 })).toBe(false)
    expect(by('weighed 82.4', { kg: 82 })).toBe(false)
    expect(by('1,000 steps', { steps: 1 })).toBe(false)
  })

  it('names a text by its words in order, without its amount or its folder, and a number by its digits', () => {
    expect(by('tick Food A, Food B and Food C', { item: 'Food B' })).toBe(true)
    expect(by('ate the rice and the oats', { item: 'Rice (1 cup)' })).toBe(true)
    expect(by('ate the rice', { item: 'Meal 2: Rice (1 cup)' })).toBe(true)
    expect(by('two eggs please', { item: 'eggs', count: 2 })).toBe(false)
    expect(by('weighed 180.4 today', { kg: 180.4 })).toBe(true)
    // An op's name is the verb, not something the owner has to say.
    expect(by('make Food A optional', { changes: [{ op: 'set_optional', item: 'Food A' }] })).toBe(
      true,
    )
  })

  it('never names a time by its minutes or seconds: only a folder’s colon is followed by a space', () => {
    expect(by('add 30 minutes of cardio', { at: '07:30' })).toBe(false)
    expect(by('use 00', { at: '2026-12-11T07:30:00' })).toBe(false)
    // The whole time, and a folder's item, are still named.
    expect(by('at 07:30 please', { at: '07:30' })).toBe(true)
    expect(by('tick Rice', { item: 'Meal 2: Rice' })).toBe(true)
  })

  it('tells a change of the same kind from another op or a switch the other way', () => {
    const optional = (item: string, on: boolean) => ({
      changes: [{ op: 'set_optional', item, optional: on }],
    })
    const ran = callShape('meal.change_plan', optional('Rice', true))
    expect(callShape('meal.change_plan', optional('Oats', true))).toBe(ran)
    expect(callShape('meal.change_plan', optional('Oats', false))).not.toBe(ran)
    expect(
      callShape('meal.change_plan', { changes: [{ op: 'remove_item', item: 'Oats' }] }),
    ).not.toBe(ran)
    expect(callShape('meal.check', { item: 'Food B' })).toBe(
      callShape('meal.check', { item: 'Food A' }),
    )
  })

  it('names nothing it can’t see in the words: another item, a word out of order, an empty input', () => {
    expect(by('tick Food A and Food B', { item: 'Food C' })).toBe(false)
    expect(by('tick the chicken', { item: 'Chicken breast' })).toBe(false)
    expect(by('a food', { item: 'Food A' })).toBe(false)
    expect(by('end the day', {})).toBe(false)
    expect(by('tick Food A', { item: 'Food A', note: 'after the gym' })).toBe(false)
  })
})

describe('more of the same kind (#1183)', () => {
  it('keeps a switch in the shape, so a switch the other way is another kind', () => {
    const input = z.object({
      target: z.string(),
      power: z.enum(['on', 'off']),
      changes: z.array(z.object({ op: z.literal('set'), mode: z.enum(['a', 'b']) })).optional(),
    })
    const switches = switchKeys(input) ?? new Set<string>()
    expect([...switches].sort()).toEqual(['mode', 'op', 'power'])
    const on = callShape('lamps.set', { target: 'Kitchen', power: 'on' }, switches)
    expect(callShape('lamps.set', { target: 'Hall', power: 'on' }, switches)).toBe(on)
    expect(callShape('lamps.set', { target: 'all', power: 'off' }, switches)).not.toBe(on)
  })

  it('counts a call as deleting when one of its ops starts with a deleting word', () => {
    expect(deletesByOp({ changes: [{ op: 'remove_item', item: 'Rice' }] })).toBe(true)
    expect(deletesByOp({ changes: [{ op: 'set_optional', item: 'Rice' }] })).toBe(false)
    // Only an op's value counts: a food called "Remove me" deletes nothing.
    expect(deletesByOp({ item: 'Remove me' })).toBe(false)
  })
})
