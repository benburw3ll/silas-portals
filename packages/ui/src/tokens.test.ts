import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { cssVariables, FAMILIES, levelTone, tokens, type Family } from './tokens.ts'

const css = await readFile(new URL('./styles/tokens.css', import.meta.url), 'utf8')

/** The custom properties tokens.css declares for one family. */
function declared(family: Family): Record<string, string> {
  const block = new RegExp(`\\[data-wb-family='${family}'\\]\\s*\\{([^}]*)\\}`).exec(css)?.[1]
  if (block === undefined) throw new Error(`tokens.css has no block for ${family}`)
  return Object.fromEntries(
    [...block.matchAll(/(--wb-[\w-]+):\s*([^;]+);/g)].map((m) => [m[1] ?? '', m[2]?.trim() ?? '']),
  )
}

/** WCAG's relative luminance of an opaque #rrggbb colour. */
function luminance(hex: string): number {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex)
  if (m === null) throw new Error(`${hex} is not an opaque #rrggbb colour`)
  const [r, g, b] = [m[1], m[2], m[3]].map((h) => {
    const c = parseInt(h ?? '0', 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0)
}

/** WCAG's contrast ratio of two opaque colours, 1 to 21. */
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05)
}

describe('tokens', () => {
  it.each<Family>(['glass', 'panel', 'console'])(
    'tokens.css matches tokens.ts for %s',
    (family) => {
      expect(declared(family)).toEqual(cssVariables(family))
    },
  )

  it.each<Family>(['glass', 'panel', 'console'])(
    'gives %s the six menu tokens, bright text on an opaque dark list (#981)',
    (family) => {
      const vars = declared(family)
      const menu = [
        '--wb-menu-bg',
        '--wb-menu-border',
        '--wb-menu-text',
        '--wb-menu-muted',
        '--wb-menu-hover',
        '--wb-menu-chosen',
      ]
      for (const name of menu) expect(vars[name]).toBe(cssVariables(family)[name])
      const { background, text, muted, hover, chosen } = tokens[family].menu
      expect(contrast(text, background)).toBeGreaterThanOrEqual(7)
      expect(contrast(muted, background)).toBeGreaterThanOrEqual(4.5)
      // The hovered and the chosen rows keep the text as bright.
      expect(contrast(text, hover)).toBeGreaterThanOrEqual(7)
      expect(contrast(text, chosen)).toBeGreaterThanOrEqual(7)
    },
  )

  it('lists every family once', () => {
    expect([...FAMILIES].sort()).toEqual(Object.keys(tokens).sort())
  })

  it('keeps v0.1’s window shapes', () => {
    expect(tokens.glass.window).toMatchObject({ radius: 20, background: 'rgb(22 22 26 / 0.87)' })
    expect(tokens.panel.window).toMatchObject({ radius: 6, background: '#111217' })
    expect(tokens.panel.font.number).toMatch(/^'Cascadia Mono'/)
  })

  it('pins the console family’s window and fonts (desktop-console.md section 4)', () => {
    expect(tokens.console.window).toEqual({
      background: 'rgb(13 13 17 / 0.94)',
      border: 'rgb(255 255 255 / 0.09)',
      radius: 10,
      padding: '14px 18px 18px',
      shadow: '0 8px 32px rgb(0 0 0 / 0.5)',
    })
    expect(tokens.console.font).toEqual({
      ui: "'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif",
      number: "'Cascadia Mono', 'Cascadia Code', Consolas, ui-monospace, monospace",
    })
  })

  it('keeps the console’s tones flat', () => {
    for (const [from, to] of Object.values(tokens.console.tone)) expect(to).toBe(from)
  })

  it('colours levels like v0.1’s usage widget', () => {
    expect([100, 50, 49, 20, 19, 0].map((p) => levelTone(p))).toEqual([
      'good',
      'good',
      'warn',
      'warn',
      'bad',
      'bad',
    ])
  })
})
