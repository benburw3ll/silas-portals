// ADR-0056: whether the owner's own words name a call's input, so a plain Telegram message runs a
// later change of the same action on what it names. Invented foods only.
import { describe, expect, it } from 'vitest'
import { callShape, namedBy } from '../src/assistant/named.ts'
import { words } from '../src/assistant/select.ts'

const by = (message: string, input: unknown) => namedBy(words(message), input)

describe('namedBy (ADR-0056)', () => {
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
