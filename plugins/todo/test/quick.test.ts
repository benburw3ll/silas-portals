// Quick add in one line (../quick.ts), shared by the widget's input and the bot: a title, a block
// length, an area tag and a day word, read from whatever order the owner types them in.
import { describe, expect, it } from 'vitest'
import { MAX_TITLE_CHARS } from '../contract.ts'
import { parseQuickAdd, whenToDay } from '../quick.ts'

describe('quick add', () => {
  it('reads a title, minutes and an area tag', () => {
    expect(parseQuickAdd('sort the mail 15m #home')).toEqual({
      title: 'sort the mail',
      minutes: 15,
      area: 'home',
      when: null,
    })
    expect(parseQuickAdd('  #garden water the plants 10 min  ')).toEqual({
      title: 'water the plants',
      minutes: 10,
      area: 'garden',
      when: null,
    })
  })

  it('reads words joined by " & " as one area, and a plain space as the end of the tag', () => {
    expect(parseQuickAdd('weed the bed 20m #Home & Garden')).toEqual({
      title: 'weed the bed',
      minutes: 20,
      area: 'Home & Garden',
      when: null,
    })
    expect(parseQuickAdd('#garden & yard water the plants')?.area).toBe('garden & yard')
    // Longer than a category's name can be: the first word only, as before.
    const long = `#${'z'.repeat(30)} & ${'q'.repeat(30)}`
    expect(parseQuickAdd(`sort the shed ${long}`)).toEqual({
      title: `sort the shed & ${'q'.repeat(30)}`,
      minutes: null,
      area: 'z'.repeat(30),
      when: null,
    })
  })

  it('reads "for 10 minutes", hours and hours with minutes', () => {
    expect(parseQuickAdd('water the plants for 10 minutes')).toEqual({
      title: 'water the plants',
      minutes: 10,
      area: null,
      when: null,
    })
    expect(parseQuickAdd('read the manual 1.5h')?.minutes).toBe(90)
    expect(parseQuickAdd('fold the laundry 1h 30m')).toEqual({
      title: 'fold the laundry',
      minutes: 90,
      area: null,
      when: null,
    })
  })

  it('leaves the area and the minutes null when the line has none', () => {
    expect(parseQuickAdd('go for a walk')).toEqual({
      title: 'go for a walk',
      minutes: null,
      area: null,
      when: null,
    })
  })

  it('answers null when nothing is left for a title', () => {
    expect(parseQuickAdd('#home')).toBeNull()
    expect(parseQuickAdd('15m')).toBeNull()
    expect(parseQuickAdd(' #home 15m ')).toBeNull()
    expect(parseQuickAdd('')).toBeNull()
  })

  it('drops minutes out of range, keeping the title', () => {
    expect(parseQuickAdd('nap 300m')).toEqual({
      title: 'nap',
      minutes: null,
      area: null,
      when: null,
    })
    expect(parseQuickAdd('nap 0m')).toEqual({ title: 'nap', minutes: null, area: null, when: null })
    expect(parseQuickAdd('nap 5h')?.minutes).toBeNull()
  })

  it('cuts a long title to the most a title holds', () => {
    const quick = parseQuickAdd(`${'z'.repeat(MAX_TITLE_CHARS + 80)} 15m #home`)
    expect(quick?.title).toBe('z'.repeat(MAX_TITLE_CHARS))
    expect(quick?.minutes).toBe(15)
    expect(quick?.area).toBe('home')
  })

  it('never ends a cut title on a space', () => {
    const title = parseQuickAdd(`${'z'.repeat(MAX_TITLE_CHARS - 1)} more words`)?.title
    expect(title).toBe('z'.repeat(MAX_TITLE_CHARS - 1))
  })

  it('removes the minutes where they matched, not an earlier look-alike', () => {
    expect(parseQuickAdd('cut the 20mm pipe 20m')).toEqual({
      title: 'cut the 20mm pipe',
      minutes: 20,
      area: null,
      when: null,
    })
  })

  it('keeps a number that is part of the words, and a tag must start with a letter', () => {
    expect(parseQuickAdd('take 2 mins to breathe')?.minutes).toBeNull()
    expect(parseQuickAdd('fix #3 bug')).toEqual({
      title: 'fix #3 bug',
      minutes: null,
      area: null,
      when: null,
    })
  })
})

describe('a day word in quick add (ADR-0055)', () => {
  // 2026-03-02 is a Monday.
  const MONDAY = '2026-03-02'

  it('reads the last word as the day, with the rest in any order', () => {
    expect(parseQuickAdd('call the vet tomorrow')).toEqual({
      title: 'call the vet',
      minutes: null,
      area: null,
      when: { kind: 'tomorrow' },
    })
    expect(parseQuickAdd('mow the lawn 25m #garden on saturday')).toEqual({
      title: 'mow the lawn',
      minutes: 25,
      area: 'garden',
      when: { kind: 'weekday', weekday: 6 },
    })
    expect(parseQuickAdd('mow the lawn fri 25m')).toMatchObject({
      title: 'mow the lawn',
      minutes: 25,
      when: { kind: 'weekday', weekday: 5 },
    })
    expect(parseQuickAdd('sort the shed backlog')?.when).toEqual({ kind: 'backlog' })
    expect(parseQuickAdd('water the plants Today')?.when).toEqual({ kind: 'today' })
  })

  it('keeps a day word that is the whole title or sits inside it', () => {
    expect(parseQuickAdd('tomorrow')).toEqual({
      title: 'tomorrow',
      minutes: null,
      area: null,
      when: null,
    })
    expect(parseQuickAdd('plan saturday picnic')?.when).toBeNull()
  })

  it('keeps bare "sat" and "sun" as words, and reads "saturday" and "sunday" as days', () => {
    expect(parseQuickAdd('sit in the sun')).toEqual({
      title: 'sit in the sun',
      minutes: null,
      area: null,
      when: null,
    })
    expect(parseQuickAdd('Example task sat')).toMatchObject({
      title: 'Example task sat',
      when: null,
    })
    expect(parseQuickAdd('Example task sunday')).toMatchObject({
      title: 'Example task',
      when: { kind: 'weekday', weekday: 0 },
    })
    expect(parseQuickAdd('Example task Saturday 25m')).toMatchObject({
      title: 'Example task',
      minutes: 25,
      when: { kind: 'weekday', weekday: 6 },
    })
  })

  it('keeps "backlog" in the title after an article, and reads it as the Backlog otherwise', () => {
    expect(parseQuickAdd('review the backlog')).toEqual({
      title: 'review the backlog',
      minutes: null,
      area: null,
      when: null,
    })
    expect(parseQuickAdd('groom my backlog 25m')).toMatchObject({
      title: 'groom my backlog',
      minutes: 25,
      when: null,
    })
    expect(parseQuickAdd('Example task backlog')).toMatchObject({
      title: 'Example task',
      when: { kind: 'backlog' },
    })
  })

  it('turns a day word into an owner day, a weekday always ahead', () => {
    expect(whenToDay({ kind: 'today' }, MONDAY)).toBe(MONDAY)
    expect(whenToDay({ kind: 'tomorrow' }, MONDAY)).toBe('2026-03-03')
    expect(whenToDay({ kind: 'weekday', weekday: 4 }, MONDAY)).toBe('2026-03-05')
    // "mon" said on a Monday is a week away.
    expect(whenToDay({ kind: 'weekday', weekday: 1 }, MONDAY)).toBe('2026-03-09')
    expect(whenToDay({ kind: 'backlog' }, MONDAY)).toBeNull()
  })
})
