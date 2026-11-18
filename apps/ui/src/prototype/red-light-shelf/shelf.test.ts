import { describe, expect, it } from 'vitest'
import { BULBS, cantShowRed, draftOf, freeByRoom, groupsOf, isFree, modelFor } from './data.ts'

// The stand-in house is the brief's: 8, 22 and 40 synthetic bulbs, a rule per bulb at most.
describe('the bulbs ledger', () => {
  it('has forty bulbs with their own ids; 6, 17 and 30 of them show colour', () => {
    expect(new Set(BULBS.map((b) => b.id)).size).toBe(40)
    const colour = (n: number) => BULBS.slice(0, n).filter((b) => b.kind === 'colour').length
    expect([colour(8), colour(22), colour(40)]).toEqual([6, 17, 30])
  })

  it('rules about a quarter of the colour bulbs, one switched off and one unreachable', () => {
    const m = modelFor(22, 'mixed')
    const states = Object.values(m.rules).map((r) => r.state)
    expect(states).toHaveLength(5)
    expect(states.filter((v) => v === 'off')).toHaveLength(1)
    expect(states.filter((v) => v === 'unreachable')).toHaveLength(1)
    expect(
      Object.keys(m.rules).every((id) => BULBS.find((b) => b.id === id)?.kind === 'colour'),
    ).toBe(true)
  })

  it('ties a goal’s bulbs to one time, a red goal first, then by the next deadline', () => {
    const mixed = groupsOf(modelFor(40, 'mixed'))
    expect(mixed.map((g) => `${g.time} ${g.day}`)).toEqual([
      '10:00 today',
      '13:00 today',
      '21:30 today',
      '07:15 tomorrow',
    ])
    const red = groupsOf(modelFor(22, 'red'))
    expect(red[0]?.red).toBe(true)
    expect(red[0]?.rows.filter((r) => r.state === 'red')).toHaveLength(2)
  })

  it('keeps a bulb in one place: ruled, waiting, free or unable to show red', () => {
    const m = modelFor(22, 'waiting')
    const free = freeByRoom(m).flatMap((g) => g.bulbs)
    expect(free.length + Object.keys(m.rules).length + 1 + cantShowRed(m).length).toBe(22)
    expect(free.every((b) => isFree(m, b))).toBe(true)
    expect(freeByRoom(m).at(-1)?.room).toBeNull()
    expect(freeByRoom(m, 'loft').every((g) => g.room === 'Loft')).toBe(true)
  })

  it('drafts with the goal’s own time, and reads nothing without a goal', () => {
    const m = modelFor(40, 'mixed')
    expect(draftOf(m, 'example goal by 9:05')?.time).toBe('10:00')
    expect(draftOf(m, 'Fifth Goal by 9:05')?.time).toBe('09:05')
    expect(draftOf(m, 'Fifth Goal')).toBeNull()
    expect(draftOf(m, 'something by 10:00')).toBeNull()
  })
})
