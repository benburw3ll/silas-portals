// Quick add in one line (../quick.ts), shared by the widget's input and the bot: a title, a block
// length and an area tag, read from whatever order the owner types them in.
import { describe, expect, it } from 'vitest'
import { MAX_TITLE_CHARS } from '../contract.ts'
import { parseQuickAdd } from '../quick.ts'

describe('quick add', () => {
  it('reads a title, minutes and an area tag', () => {
    expect(parseQuickAdd('sort the mail 15m #home')).toEqual({
      title: 'sort the mail',
      minutes: 15,
      area: 'home',
    })
    expect(parseQuickAdd('  #garden water the plants 10 min  ')).toEqual({
      title: 'water the plants',
      minutes: 10,
      area: 'garden',
    })
  })

  it('reads "for 10 minutes", hours and hours with minutes', () => {
    expect(parseQuickAdd('water the plants for 10 minutes')).toEqual({
      title: 'water the plants',
      minutes: 10,
      area: null,
    })
    expect(parseQuickAdd('read the manual 1.5h')?.minutes).toBe(90)
    expect(parseQuickAdd('fold the laundry 1h 30m')).toEqual({
      title: 'fold the laundry',
      minutes: 90,
      area: null,
    })
  })

  it('leaves the area and the minutes null when the line has none', () => {
    expect(parseQuickAdd('go for a walk')).toEqual({
      title: 'go for a walk',
      minutes: null,
      area: null,
    })
  })

  it('answers null when nothing is left for a title', () => {
    expect(parseQuickAdd('#home')).toBeNull()
    expect(parseQuickAdd('15m')).toBeNull()
    expect(parseQuickAdd(' #home 15m ')).toBeNull()
    expect(parseQuickAdd('')).toBeNull()
  })

  it('drops minutes out of range, keeping the title', () => {
    expect(parseQuickAdd('nap 300m')).toEqual({ title: 'nap', minutes: null, area: null })
    expect(parseQuickAdd('nap 0m')).toEqual({ title: 'nap', minutes: null, area: null })
    expect(parseQuickAdd('nap 5h')?.minutes).toBeNull()
  })

  it('cuts a long title to the most a title holds', () => {
    const quick = parseQuickAdd(`${'z'.repeat(MAX_TITLE_CHARS + 80)} 15m #home`)
    expect(quick?.title).toBe('z'.repeat(MAX_TITLE_CHARS))
    expect(quick?.minutes).toBe(15)
    expect(quick?.area).toBe('home')
  })

  // Bug: the title is cut after the trim, so a cut that lands on a space keeps it. Fix in
  // quick.ts: `.trim().slice(0, MAX_TITLE_CHARS).trimEnd()`.
  it.fails('never ends a cut title on a space', () => {
    const title = parseQuickAdd(`${'z'.repeat(MAX_TITLE_CHARS - 1)} more words`)?.title
    expect(title).toBe('z'.repeat(MAX_TITLE_CHARS - 1))
  })

  // Bug: a match is removed with `rest.replace(match[0], ' ')`, which drops the first place that
  // text appears, not the place it matched: " 20m" comes out of "20mm". Fix in quick.ts: cut at
  // the match, `rest = rest.slice(0, m.index) + ' ' + rest.slice(m.index + m[0].length)`, for
  // the tag, the hours and the minutes alike.
  it.fails('removes the minutes where they matched, not an earlier look-alike', () => {
    expect(parseQuickAdd('cut the 20mm pipe 20m')).toEqual({
      title: 'cut the 20mm pipe',
      minutes: 20,
      area: null,
    })
  })

  it.todo('reads "1h30m" with no space between the hours and the minutes')
})
