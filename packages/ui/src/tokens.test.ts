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

describe('tokens', () => {
  it.each<Family>(['glass', 'panel', 'console'])(
    'tokens.css matches tokens.ts for %s',
    (family) => {
      expect(declared(family)).toEqual(cssVariables(family))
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
