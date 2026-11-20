// The console's status rule (#697), on a fake clock: noon on an invented day, in this machine's zone.
import { describe, expect, it } from 'vitest'
import type { Portal, PortalState } from './data.ts'
import { beltSummary, consoleStatus, span, wanting } from './status.ts'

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
    expect(s.count?.sign).toBe('+')
    expect(span(s.count?.at ?? NOW, NOW)).toBe('00:01:30')
    // A red from its tone alone, with no due view past its time, counts nothing.
    expect(consoleStatus([portal('b', 'bad')], [], true, NOW).count).toBeNull()
  })

  it('a portal that needs setup is 1 WAITING, named with its words', () => {
    const s = consoleStatus([portal('a', 'good'), portal('c', 'warn', 'Set up')], [], true, NOW)
    expect(s).toMatchObject({ level: 'waiting', chip: '1 WAITING', name: 'Example c' })
    expect(s.words).toBe('Set up')
    expect(s.portal?.id).toBe('c')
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
    expect(beltSummary(portals).parts).toEqual([
      '2 ready',
      '1 to set up',
      '1 no data yet',
      '1 not responding',
    ])
    expect(wanting(portals).map((p) => p.id)).toEqual(['e', 'c'])
  })
})
