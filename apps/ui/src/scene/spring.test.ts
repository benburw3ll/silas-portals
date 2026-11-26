// @vitest-environment jsdom
// The desktop's spring (ADR-0069 decision 5): the same pinned samples as the shell's copy, the
// overshoot held to 6 px whatever the travel, and the CSS that carries it to each block.
import { describe, expect, it } from 'vitest'
import {
  eased,
  easing,
  landed,
  LANDING,
  moveBlock,
  MOST_PAST,
  spring,
  transitions,
} from './spring.ts'

const round = (n: number) => Math.round(n * 10_000) / 10_000

describe('the spring (ADR-0069)', () => {
  it('passes through the pinned samples, from exactly 0 to exactly 1', () => {
    const pins: [number, number][] = [
      [0.1, 0.2099],
      [0.25, 0.7189],
      [0.4, 0.9949],
      [0.5, 1.0495],
      [0.55, 1.0543],
      [0.75, 1.0235],
      [0.9, 1.0035],
    ]
    for (const [x, p] of pins) expect(round(spring(x)), String(x)).toBe(p)
    expect(spring(-1)).toBe(0)
    expect(spring(0)).toBe(0)
    expect(spring(1)).toBe(1)
    expect(spring(2)).toBe(1)
  })

  it('holds a 632 px move to 6 px past its end, and a short one to its own 5.4%', () => {
    const past = (travel: number) =>
      Math.max(
        ...Array.from({ length: 10_001 }, (_, i) => (eased(i / 10_000, travel) - 1) * travel),
      )
    expect(past(632)).toBeGreaterThan(MOST_PAST - 0.05)
    expect(past(632)).toBeLessThanOrEqual(MOST_PAST + 0.01)
    expect(past(2000)).toBeLessThanOrEqual(MOST_PAST + 0.01)
    // A move short enough keeps the whole spring.
    expect(round(eased(0.55, 80))).toBe(1.0543)
    expect(eased(0.55, 0)).toBe(spring(0.55))
    // Below its place it is the spring as it is, for any travel.
    expect(eased(0.25, 632)).toBe(spring(0.25))
  })

  it('writes a CSS linear() easing from the eased samples, one per travel bucket', () => {
    const long = easing(632)
    expect(long).toMatch(/^linear\(0, [\d., ]+, 1\)$/)
    const points = long.slice('linear('.length, -1).split(', ').map(Number)
    expect(points).toHaveLength(41)
    // Rounded up to a bucket, so the overshoot in the CSS is never more than the travel's own.
    expect(Math.max(...points)).toBeLessThanOrEqual(1 + MOST_PAST / 632)
    expect(Math.max(...points)).toBeGreaterThan(1)
    expect(easing(630)).toBe(long)
    expect(easing(-632)).toBe(long)
    expect(easing(20)).toBe(easing(80))
    expect(easing(20)).not.toBe(long)
  })

  it('gives each side its own easing and the block its delay', () => {
    const from = { x: 24, y: 400, width: 880, height: 676 }
    const to = { x: 24, y: 100, width: 1176, height: 976 }
    const css = transitions(from, to, { ms: 520, delay: 48 })
    const parts = css.split(/, (?=[a-z]+ \d)/)
    expect(parts.map((p) => p.split(' ')[0])).toEqual(['left', 'top', 'width', 'height'])
    for (const p of parts) expect(p).toMatch(/^[a-z]+ 520ms linear\(.*\) 48ms$/)
    expect(parts[1]).toContain(easing(300))
    expect(parts[2]).toContain(easing(296))
    expect(parts[0]).toContain(easing(0))
  })

  it('lands a shrink without going under its end, its foot where it was, as the shell does', () => {
    // The grown pane sinking back to the pane, as on Shrink (the shell pins the same sample).
    const grown = { x: 248, y: 516, width: 951, height: 799 }
    const pane = { x: 248, y: 684, width: 655, height: 631 }
    for (let i = 0; i <= 10_000; i++) {
      const p = landed(i / 10_000)
      const width = grown.width + (pane.width - grown.width) * p
      const y = grown.y + (pane.y - grown.y) * p
      const height = grown.height + (pane.height - grown.height) * p
      expect(width).toBeGreaterThanOrEqual(655)
      expect(height).toBeGreaterThanOrEqual(631)
      expect(y + height).toBeCloseTo(1315, 9)
    }
    expect(landed(0.55)).toBe(1)
    expect(landed(0.25)).toBe(spring(0.25))
    const points = LANDING.slice('linear('.length, -1).split(', ').map(Number)
    expect(points).toHaveLength(41)
    expect(Math.max(...points)).toBe(1)
    // Shrinking, the size and the place beside it land; growing back, both may go past.
    const sinks = transitions(grown, pane, { ms: 520, delay: 0 }).split(/, (?=[a-z]+ \d)/)
    expect(sinks.map((p) => p.includes(LANDING))).toEqual([true, true, true, true])
    const rises = transitions(pane, grown, { ms: 520, delay: 0 }).split(/, (?=[a-z]+ \d)/)
    expect(rises[1]).toContain(easing(-168))
    expect(rises[3]).toContain(easing(168))
  })

  it('moves an element from where it is drawn, or puts it there at once', () => {
    const el = document.createElement('div')
    document.body.append(el)
    moveBlock(el, { x: 24, y: 400, width: 288, height: 80 }, null)
    expect(el.style.transition).toBe('none')
    expect([el.style.left, el.style.top, el.style.width, el.style.height]).toEqual([
      '24px',
      '400px',
      '288px',
      '80px',
    ])
    moveBlock(el, { x: 24, y: 100, width: 584, height: 80 }, { ms: 520, delay: 24 })
    expect(el.style.transition).toContain(`top 520ms ${easing(300)} 24ms`)
    expect(el.style.transition).toContain(`width 520ms ${easing(296)} 24ms`)
    expect(el.style.top).toBe('100px')
    // Shut, it is hidden once the move is over; shown, at once.
    moveBlock(el, { x: 24, y: 100, width: 584, height: 0 }, { ms: 520, delay: 0 }, true)
    expect(el.style.visibility).toBe('hidden')
    expect(el.style.transition).toContain('visibility 520ms linear 0ms')
    moveBlock(el, { x: 24, y: 100, width: 584, height: 80 }, null, false)
    expect(el.style.visibility).toBe('visible')
    expect(el.style.transition).toBe('none')
  })
})
