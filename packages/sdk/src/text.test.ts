import { describe, expect, it } from 'vitest'
import { LinePayload, MAX_GLANCE_TEXT_CHARS } from './glance.ts'
import { exportPathSegments } from './exports.ts'
import { cleanStatus, MAX_STATUS_TEXT_CHARS } from './status.ts'

/** A high surrogate with no low one after it: half an emoji, which shows as a broken glyph. */
const LONE_HALF = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/

describe('the one-line cut', () => {
  it('never leaves half an emoji in a glance text', () => {
    // The emoji's two halves straddle the cut, at MAX_GLANCE_TEXT_CHARS - 2 and - 1.
    const value = 'a'.repeat(MAX_GLANCE_TEXT_CHARS - 2) + '😀 and more'
    const cut = LinePayload.parse({ value, state: '', tone: 'neutral' }).value
    expect(cut).not.toMatch(LONE_HALF)
    expect(cut.endsWith('…')).toBe(true)
    expect(cut.length).toBeLessThanOrEqual(MAX_GLANCE_TEXT_CHARS)
  })

  it('never leaves half an emoji in a status step', () => {
    const step = 'b'.repeat(MAX_STATUS_TEXT_CHARS - 2) + '🔌 and more'
    const s = cleanStatus({ state: 'needs-setup', step })
    expect(s?.state).toBe('needs-setup')
    const cut = s?.state === 'needs-setup' ? s.step : ''
    expect(cut).not.toMatch(LONE_HALF)
    expect(cut.length).toBeLessThanOrEqual(MAX_STATUS_TEXT_CHARS)
  })

  it('keeps a short text whole', () => {
    expect(LinePayload.parse({ value: ' 72.4  kg 😀 ', state: '', tone: 'good' }).value).toBe(
      '72.4 kg 😀',
    )
  })
})

describe('exportPathSegments', () => {
  it('takes a relative path of plain names', () => {
    expect(exportPathSegments('Weight/weight-log.csv')).toEqual(['Weight', 'weight-log.csv'])
    expect(exportPathSegments('console.csv')).toEqual(['console.csv'])
  })

  it.each(['CON', 'nul.csv', 'Logs/com1', 'lpt9.txt/a.csv', 'Aux'])(
    'refuses %j, a name Windows keeps for a device',
    (path) => {
      expect(() => exportPathSegments(path)).toThrow(/a name Windows refuses/)
    },
  )
})
