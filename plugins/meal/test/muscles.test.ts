import { describe, expect, it } from 'vitest'
import { isRestName, MUSCLES, musclesOf } from '../muscles.ts'

describe('musclesOf', () => {
  it('reads the groups a split day names, in the figure order', () => {
    expect(musclesOf(['Back & Traps'])).toEqual(['traps', 'back'])
    expect(musclesOf(['Chest & Calves'])).toEqual(['chest', 'calves'])
    expect(musclesOf(['Quads & Hams'])).toEqual(['quads', 'hamstrings'])
    expect(musclesOf(['Shoulders'])).toEqual(['shoulders'])
    expect(musclesOf(['Arms'])).toEqual(['biceps', 'triceps', 'forearms'])
  })

  it('reads whole regions, and two days logged on one', () => {
    expect(musclesOf(['Push'])).toEqual(['shoulders', 'chest', 'triceps'])
    expect(musclesOf(['Pull day'])).toEqual(['traps', 'back', 'biceps'])
    expect(musclesOf(['Leg day'])).toEqual(['glutes', 'quads', 'hamstrings', 'calves'])
    expect(musclesOf(['Full body'])).toEqual([...MUSCLES])
    expect(musclesOf(['Chest', 'Abs'])).toEqual(['chest', 'abs'])
  })

  it('takes the lower back as the back, and lights nothing for a name it does not know', () => {
    expect(musclesOf(['Lower back'])).toEqual(['back'])
    expect(musclesOf(['Upper back'])).toEqual(['traps', 'back'])
    expect(musclesOf(['Cardio'])).toEqual([])
    expect(musclesOf(['Rest'])).toEqual([])
    expect(musclesOf([])).toEqual([])
  })
})

describe('isRestName', () => {
  it('is a rest day by its name alone, in any case', () => {
    expect(isRestName('Rest')).toBe(true)
    expect(isRestName('rest day')).toBe(true)
    expect(isRestName('Arms')).toBe(false)
    expect(isRestName('Rest of the back')).toBe(false)
  })
})
