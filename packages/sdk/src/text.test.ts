import { describe, expect, it } from 'vitest'
import { LinePayload, MAX_GLANCE_TEXT_CHARS } from './glance.ts'
import { exportPathSegments } from './exports.ts'
import { clamp, daysAgo, dayWords, noLinks, oneLine, squash, toBase64 } from './index.ts'
import { cleanStatus, MAX_STATUS_TEXT_CHARS } from './status.ts'

/** A high surrogate with no low one after it: half an emoji, which shows as a broken glyph. */
const LONE_HALF = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/

describe('squash', () => {
  it('makes every run of whitespace one space and trims the ends', () => {
    expect(squash('  Example \n\t portal  line \r\n')).toBe('Example portal line')
  })

  it('gives "" for an empty text and for whitespace alone', () => {
    expect(squash('')).toBe('')
    expect(squash(' \n\t ')).toBe('')
  })
})

describe('oneLine', () => {
  it('keeps a text that fits whole, squashed', () => {
    expect(oneLine(' two\n lines ', 9)).toBe('two lines')
    expect(oneLine('', 5)).toBe('')
  })

  it('cuts a longer text to `max` with "…"', () => {
    expect(oneLine('abcdefgh', 5)).toBe('abcd…')
    expect(oneLine('abcdefgh', 1)).toBe('…')
  })

  it('never leaves half an emoji at the cut', () => {
    // The emoji's two halves are at 3 and 4: a cut to 5 would keep only the first.
    const cut = oneLine('abc😀defgh', 5)
    expect(cut).toBe('abc…')
    expect(cut).not.toMatch(LONE_HALF)
    expect(oneLine('abc😀defgh', 6)).toBe('abc😀…')
  })

  it('is never longer than `max`, so a `max` under 1 gives ""', () => {
    expect(oneLine('abc', 0)).toBe('')
    expect(oneLine('abc', -2)).toBe('')
    expect(oneLine('abc', Number.NaN)).toBe('')
  })
})

describe('noLinks', () => {
  // Moved here from Deals' links test with the helper (DC-22).
  it('takes every link out of text a page could have written', () => {
    expect(noLinks('Code SAVE20, activate at https://phish.example/login now')).toBe(
      'Code SAVE20, activate at now',
    )
    expect(noLinks('See www.example-store.com/deal or example.org/x?y=1 for terms')).toBe(
      'See or for terms',
    )
    expect(noLinks('Same oats, 24 oz')).toBe('Same oats, 24 oz')
  })
})

describe('toBase64', () => {
  it('gives the base64 of the bytes, past one chunk and from a view into a larger buffer', () => {
    const decoded = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
    const bytes = Uint8Array.from({ length: 0x8000 * 2 + 5 }, (_, i) => (i * 7) % 256)
    expect(decoded(toBase64(bytes))).toEqual(bytes)
    expect(toBase64(bytes.subarray(1, 4))).toBe('Bw4V')
    expect(toBase64(new Uint8Array())).toBe('')
  })
})

describe('clamp', () => {
  it('keeps a number inside the range and pulls one outside to the nearer end', () => {
    expect(clamp(5, 1, 10)).toBe(5)
    expect(clamp(-3, 1, 10)).toBe(1)
    expect(clamp(99, 1, 10)).toBe(10)
    expect(clamp(2.5, 0, 255)).toBe(2.5)
    expect(clamp(Number.POSITIVE_INFINITY, 0, 255)).toBe(255)
  })

  it('leaves NaN as NaN, and gives `hi` for a range given backwards', () => {
    expect(clamp(Number.NaN, 0, 255)).toBeNaN()
    expect(clamp(5, 10, 1)).toBe(1)
  })
})

describe('dayWords', () => {
  it('says yesterday for the day before today, else the weekday and the date (#1442)', () => {
    expect(dayWords('2026-11-30', '2026-12-01')).toBe('yesterday')
    expect(dayWords('2026-12-01', '2026-12-03')).toBe('Tue, Dec 1')
    expect(dayWords('2025-12-31', '2026-01-01')).toBe('yesterday')
    // With no today, a kept line never says yesterday.
    expect(dayWords('2026-11-30')).toBe('Mon, Nov 30')
  })
})

describe('daysAgo', () => {
  it('says days, then weeks from 14, then months from 60', () => {
    expect(daysAgo(-1)).toBe('today')
    expect(daysAgo(0)).toBe('today')
    expect(daysAgo(1)).toBe('yesterday')
    expect(daysAgo(13)).toBe('13 days ago')
    expect(daysAgo(14)).toBe('2 weeks ago')
    expect(daysAgo(59)).toBe('8 weeks ago')
    expect(daysAgo(60)).toBe('2 months ago')
  })
})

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
