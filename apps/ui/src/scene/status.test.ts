// The console's status rule (#697), on a fake clock: noon on an invented day, in this machine's zone.
import { describe, expect, it } from 'vitest'
import type { Portal, PortalState } from './data.ts'
import { beltSummary, BRIEF_TICKER, consoleStatus, span, wanting } from './status.ts'

const NOW = new Date(2000, 0, 1, 12, 0, 0)
const at = (h: number, m: number, s = 0) => new Date(2000, 0, 1, h, m, s)
const portal = (id: string, tone: PortalState['tone'], word = ''): Portal => ({
  id,
  name: `Example ${id}`,
  glyph: 'generic',
  state: { word, tone, off: false },
  views: [],
})
const due = (p: string, title: string, when: Date) => ({ portal: p, title, state: '', at: when })

describe('the console status rule (#697)', () => {
  it('one failing portal is 1 RED, with its name and the time since its due time', () => {
    const s = consoleStatus(
      [portal('a', 'good'), portal('b', 'bad', 'Not responding'), portal('c', 'warn', 'Set up')],
      [due('a', 'Zorbulon', at(11, 0)), due('b', 'Example check', at(11, 58, 30))],
      true,
      NOW,
    )
    expect(s).toMatchObject({ level: 'red', chip: '1 RED', name: 'Example b' })
    expect(s.words).toBe('Not responding')
    // The chip's list counts the red ones alone, never the one waiting.
    expect(s.counted.map((p) => p.id)).toEqual(['b'])
    expect(s.count?.sign).toBe('+')
    expect(span(s.count?.at ?? NOW, NOW)).toBe('00:01:30')
    // A red from its tone alone, with no due view past its time, counts nothing.
    expect(consoleStatus([portal('b', 'bad')], [], true, NOW).count).toBeNull()
  })

  it('a warn about today is 1 WAITING, named with its words', () => {
    const s = consoleStatus(
      [portal('a', 'good'), portal('c', 'warn', 'Not logged today')],
      [],
      true,
      NOW,
    )
    expect(s).toMatchObject({ level: 'waiting', chip: '1 WAITING', name: 'Example c' })
    expect(s.words).toBe('Not logged today')
    expect(s.portal?.id).toBe('c')
    expect(s.counted.map((p) => p.id)).toEqual(['c'])
  })

  it('a portal that only needs setup holds no chip amber, and is still listed as wanting (#1433)', () => {
    const setup: Portal = {
      ...portal('c', 'warn', 'Set up in the hub'),
      state: { word: 'Set up in the hub', tone: 'warn', off: false, setup: true },
    }
    const s = consoleStatus([portal('a', 'good'), setup], [], true, NOW)
    expect(s).toMatchObject({ level: 'clear', chip: 'ALL CLEAR', counted: [] })
    expect(wanting([portal('a', 'good'), setup]).map((p) => p.id)).toEqual(['c'])
    // Beside a warn that is about today, only that one is counted.
    const both = consoleStatus([setup, portal('d', 'warn', 'Not logged today')], [], true, NOW)
    expect(both).toMatchObject({ chip: '1 WAITING', name: 'Example d' })
    expect(both.counted.map((p) => p.id)).toEqual(['d'])
  })

  it('with nothing timed still to come, names the first open untimed item, with no count (#1433)', () => {
    const untimed = (p: string, title: string, state: string) => ({
      portal: p,
      title,
      state,
      at: null,
    })
    const dues = [
      due('a', 'Past one', at(11, 0)),
      untimed('a', 'Everything checked', 'Done'),
      untimed('b', 'Nothing left today', ''),
      untimed('c', 'Lunch: Example soup', '2 of 6'),
      untimed('d', 'Example task', 'next'),
    ]
    const s = consoleStatus([portal('a', 'good')], dues, true, NOW)
    expect(s).toMatchObject({
      level: 'clear',
      chip: 'ALL CLEAR',
      name: 'Lunch: Example soup',
      words: '2 of 6',
      time: null,
      count: null,
    })
    // A timed item still to come wins, with its count.
    const timed = consoleStatus(
      [portal('a', 'good')],
      [...dues, due('e', 'Timed', at(13, 0))],
      true,
      NOW,
    )
    expect(timed).toMatchObject({ name: 'Timed', count: { sign: '−' } })
    // All done or empty: nothing is named.
    expect(consoleStatus([portal('a', 'good')], dues.slice(0, 3), true, NOW).name).toBe('')
  })

  it('neither is ALL CLEAR with the nearest due item still to come', () => {
    const dues = [
      due('a', 'Past one', at(11, 0)),
      due('a', 'Later one', at(15, 0)),
      due('b', 'Nearest one', at(13, 30)),
    ]
    const s = consoleStatus([portal('a', 'good'), portal('b', 'neutral')], dues, true, NOW)
    expect(s).toMatchObject({
      level: 'clear',
      chip: 'ALL CLEAR',
      name: 'Nearest one',
      portal: null,
    })
    expect(s.count?.sign).toBe('−')
    expect(span(NOW, s.count?.at ?? NOW)).toBe('01:30:00')
    expect(consoleStatus([portal('a', 'good')], [], true, NOW)).toMatchObject({ name: '' })
  })

  it('names an unread weekly report only while all is clear, and never changes the chip (#147)', () => {
    const dues = [due('a', 'Nearest one', at(13, 30))]
    expect(consoleStatus([portal('a', 'good')], dues, true, NOW, true)).toMatchObject({
      level: 'clear',
      chip: 'ALL CLEAR',
      name: BRIEF_TICKER,
      brief: true,
      portal: null,
      count: null,
    })
    // Read: the next due item again.
    expect(consoleStatus([portal('a', 'good')], dues, true, NOW, false)).toMatchObject({
      name: 'Nearest one',
    })
    // A red or waiting portal comes first, and core away says nothing of it.
    const red = consoleStatus([portal('b', 'bad')], [], true, NOW, true)
    expect(red).toMatchObject({ level: 'red', chip: '1 RED', name: 'Example b' })
    expect(red.brief).toBeUndefined()
    expect(
      consoleStatus([portal('c', 'warn', 'Not logged today')], [], true, NOW, true).brief,
    ).toBeUndefined()
    expect(consoleStatus([portal('a', 'good')], [], false, NOW, true)).toMatchObject({ name: '' })
  })

  it('says OFFLINE while core cannot be reached, whatever the portals said', () => {
    const s = consoleStatus([portal('b', 'bad')], [], false, NOW)
    expect(s).toMatchObject({ level: 'offline', chip: 'OFFLINE', name: '', count: null })
  })
})

describe('the Overview’s summary (#823)', () => {
  it('counts each state once, never as done, and lists only what the chip counts, red first', () => {
    const portals = [
      portal('a', 'good'),
      portal('b', 'good', 'Ready'),
      portal('c', 'warn', 'Set up in the hub'),
      portal('d', 'neutral', 'No data yet'),
      portal('e', 'bad', 'Not responding'),
    ]
    // "No data yet" is a portal's line, not one of the states the summary counts (#1072).
    expect(beltSummary(portals).parts).toEqual(['3 ready', '1 to set up', '1 failing'])
    expect(wanting(portals).map((p) => p.id)).toEqual(['e', 'c'])
  })

  it('counts a portal’s own word as ready, never as a state, and still lists what wants you (#1072)', () => {
    const portals = [portal('a', 'good', 'notes today'), portal('b', 'bad', 'Not responding')]
    const summary = beltSummary(portals)
    expect(summary.parts).toEqual(['1 ready', '1 failing'])
    expect(summary.parts.join(' ')).not.toContain('notes today')
    expect(wanting(portals).map((p) => p.id)).toEqual(['b'])
    // A warning in a portal's own words counts as ready and is never hidden from the list.
    const low = [...portals, portal('c', 'warn', 'Low battery')]
    expect(beltSummary(low).parts).toEqual(['2 ready', '1 failing'])
    expect(wanting(low).map((p) => p.id)).toEqual(['b', 'c'])
    // Off and offline stay states of their own.
    const off: Portal = {
      ...portal('d', 'neutral', 'Off'),
      state: { word: 'Off', tone: 'neutral', off: true },
    }
    expect(beltSummary([portal('e', 'neutral', 'Offline'), off]).parts).toEqual([
      '1 offline',
      '1 off',
    ])
  })
})
