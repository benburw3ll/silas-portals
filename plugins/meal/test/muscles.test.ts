import { describe, expect, it } from 'vitest'
import { isRestName, MUSCLES, musclesOf } from '../muscles.ts'

describe('musclesOf', () => {
  it('reads the groups a split day names, in the figure order', () => {
    expect(musclesOf(['Back & Traps'])).toEqual(['traps', 'lats', 'midBack', 'lowerBack'])
    expect(musclesOf(['Chest & Calves'])).toEqual(['chest', 'calves'])
    expect(musclesOf(['Quads & Hams'])).toEqual(['quads', 'hamstrings'])
    expect(musclesOf(['Shoulders'])).toEqual(['frontDelts', 'rearDelts'])
    expect(musclesOf(['Arms'])).toEqual(['biceps', 'triceps', 'forearms'])
  })

  it('reads whole regions, and two days logged on one', () => {
    expect(musclesOf(['Push'])).toEqual(['frontDelts', 'chest', 'triceps'])
    expect(musclesOf(['Pull day'])).toEqual(['traps', 'rearDelts', 'lats', 'midBack', 'biceps'])
    expect(musclesOf(['Leg day'])).toEqual(['glutes', 'adductors', 'quads', 'hamstrings', 'calves'])
    expect(musclesOf(['Full body'])).toEqual([...MUSCLES])
    expect(musclesOf(['Chest', 'Abs'])).toEqual(['chest', 'abs'])
  })

  it('tells a pull day from a back day, and a push day from a chest day', () => {
    expect(musclesOf(['Pull'])).not.toEqual(musclesOf(['Back']))
    expect(musclesOf(['Back'])).toEqual(['lats', 'midBack', 'lowerBack'])
    expect(musclesOf(['Push'])).not.toEqual(musclesOf(['Chest']))
    expect(musclesOf(['Chest'])).toEqual(['chest'])
  })

  it('lights each finer part on its own, and a region word every part of it', () => {
    expect(musclesOf(['Rear delts'])).toEqual(['rearDelts'])
    expect(musclesOf(['Front delts'])).toEqual(['frontDelts'])
    expect(musclesOf(['Lats'])).toEqual(['lats'])
    expect(musclesOf(['Lower back'])).toEqual(['lowerBack'])
    expect(musclesOf(['Obliques'])).toEqual(['obliques'])
    expect(musclesOf(['Core'])).toEqual(['abs', 'obliques'])
    expect(musclesOf(['Legs'])).toEqual(['glutes', 'adductors', 'quads', 'hamstrings', 'calves'])
    // The first drawing's group names still read as their whole regions.
    expect(musclesOf(['shoulders', 'back', 'abs'])).toEqual([
      'frontDelts',
      'rearDelts',
      'lats',
      'midBack',
      'lowerBack',
      'abs',
    ])
  })

  it('takes the upper back as its top, and lights nothing for a name it does not know', () => {
    expect(musclesOf(['Upper back'])).toEqual(['traps', 'lats', 'midBack'])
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
