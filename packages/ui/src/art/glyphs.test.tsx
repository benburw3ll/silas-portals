// @vitest-environment jsdom
import { GLYPHS } from '@silas/sdk'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { OrbGlyph } from './glyphs.tsx'

afterEach(cleanup)

const draw = (name: string, size = 48) => {
  const { container } = render(<OrbGlyph name={name} size={size} />)
  const svg = container.querySelector('svg')
  if (svg === null) throw new Error('no svg')
  return svg
}

describe('OrbGlyph', () => {
  it.each(GLYPHS)('draws %s at 48 px in one colour with 3.5 to 5 px marks', (name) => {
    const svg = draw(name)
    expect(svg.dataset.glyph).toBe(name)
    expect(svg.dataset.drawing).toBe('full')
    expect(svg.getAttribute('viewBox')).toBe('0 0 48 48')
    const marked = [...svg.querySelectorAll('*')]
    for (const el of marked) {
      for (const attr of ['fill', 'stroke']) {
        const value = el.getAttribute(attr)
        // One colour: currentColor or nothing, never a status colour.
        if (value !== null) expect(['currentColor', 'none']).toContain(value)
      }
      const width = el.getAttribute('stroke-width')
      if (width !== null) {
        expect(Number(width)).toBeGreaterThanOrEqual(3.5)
        expect(Number(width)).toBeLessThanOrEqual(5)
      }
    }
  })

  it.each(GLYPHS)('draws %s smaller than 40 px as its own one-colour 24 grid drawing', (name) => {
    const full = draw(name, 40)
    expect(full.dataset.drawing).toBe('full')
    const svg = draw(name, 39)
    expect(svg.dataset.drawing).toBe('small')
    expect(svg.getAttribute('viewBox')).toBe('0 0 24 24')
    expect(svg.innerHTML).not.toBe(full.innerHTML)
    for (const el of svg.querySelectorAll('[fill], [stroke]')) {
      for (const attr of ['fill', 'stroke']) {
        const value = el.getAttribute(attr)
        if (value !== null) expect(['currentColor', 'none']).toContain(value)
      }
    }
  })

  it('draws every name as a drawing of its own, at both sizes', () => {
    for (const size of [48, 16]) {
      const drawings = GLYPHS.map((name) => draw(name, size).innerHTML)
      expect(new Set(drawings).size).toBe(GLYPHS.length)
    }
  })

  it('draws generic for a name it does not know', () => {
    expect(draw('zorbulon').dataset.glyph).toBe('generic')
  })
})
