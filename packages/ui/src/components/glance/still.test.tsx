// @vitest-environment jsdom
// A still in the console's 80 px tile (#1280): the title, the picture and both lines inside the
// tile. jsdom lays nothing out, so this pins what makes it fit: the title first, the picture in
// its own box sized to what the tile has left under it, nothing laid over the title, and the two
// lines kept inside, each cut with an ellipsis. Synthetic caption and state only.
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { GlanceStill } from './Glance.tsx'

afterEach(cleanup)

/** The console's tile height (apps/ui/src/scene/console.ts); the width is any tile's. */
const TILE = { width: 240, height: 80 }
const CAPTION = 'Someone at the synthetic door, with a caption that runs on past the tile'
const STATE = 'Seen a minute ago'

const sheet = (file: string) => readFile(join(import.meta.dirname, file), 'utf8')

/** Every declaration a sheet gives `selector`, from each rule whose selector list names it. */
function rule(css: string, selector: string): string {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('}')
    .map((block) => block.split('{'))
    .filter(([sel]) => (sel ?? '').split(',').some((s) => s.trim() === selector))
    .map(([, body]) => body ?? '')
    .join('\n')
}

/** The first px number of `prop` in a rule's declarations ("padding: 10px 14px" is 10). */
function px(body: string, prop: string): number {
  const m = new RegExp(`(?:^|[\\n;])\\s*${prop}:\\s*([\\d.]+)px`).exec(body)
  return m === null ? Number.NaN : Number(m[1])
}

function still(src: string | null = 'blob:invented') {
  render(
    <GlanceStill
      state="ready"
      portalName="Example Door"
      rect={TILE}
      updatedAt={null}
      payload={{ blob: 'a'.repeat(64), caption: CAPTION, state: STATE }}
      src={src}
    />,
  )
  return screen.getByRole('region', { name: /^Example Door: / })
}

describe('a still in the 80 px tile (#1280)', () => {
  it('puts the title first, then the picture in its own box beside its two lines', () => {
    const slot = still()
    expect(slot.style.height).toBe('80px')
    const [header, body, ...rest] = [...slot.children]
    expect(rest).toEqual([])
    expect(header?.tagName).toBe('HEADER')
    expect(header?.textContent).toContain('Example Door')
    const picture = body?.querySelector('[data-still="picture"]')
    const text = body?.querySelector('[data-still="text"]')
    // The image inside its box, so the box decides its size; nothing in the title's header.
    expect(picture?.querySelector('img')?.getAttribute('alt')).toBe(CAPTION)
    expect(header?.querySelector('img, [data-still]')).toBeNull()
    // Side by side in one row, the picture first.
    expect(picture?.nextElementSibling).toBe(text)
    expect([...(text?.children ?? [])].map((p) => p.textContent)).toEqual([CAPTION, STATE])
    // Cut lines read whole on hover.
    expect(text?.getAttribute('title')).toBe(`${CAPTION} · ${STATE}`)
    // An image that can't be drawn leaves the box empty, hidden, the same size.
    fireEvent.error(picture?.querySelector('img') ?? slot)
    expect(picture?.querySelector('img')).toBeNull()
    expect(picture?.getAttribute('aria-hidden')).toBe('true')
  })

  it('sizes the picture to what the tile leaves, and keeps both lines inside at 100%, 125% and 150%', async () => {
    const css = await sheet('Glance.module.css')
    const chip = rule(await sheet('../Chip.module.css'), '.chip')
    const slot = rule(css, '.slot')
    // The title's row is the chip's height: its line, padding and border, top and bottom.
    const header = px(chip, 'line-height') + 2 * px(chip, 'padding') + 2 * px(chip, 'border')
    const body =
      TILE.height - 2 * px(slot, 'border') - 2 * px(slot, 'padding') - header - px(slot, 'gap')
    expect(body).toBe(30)
    // The picture's box takes the body's height, never a fixed one past it, and a ratio's width.
    const picture = rule(css, '.picture')
    expect(picture).toMatch(/(?:^|\n)\s*height: 100%;/)
    expect(picture).not.toMatch(/(?:^|\n)\s*height: [\d.]+px/)
    expect(picture).toMatch(/aspect-ratio: 3 \/ 2;/)
    expect(picture).toMatch(/overflow: hidden;/)
    expect(rule(css, '.stillRow')).toMatch(/(?:^|\n)\s*height: 100%;/)
    // Nothing is laid over the title: no positioning and no pull upward.
    for (const cls of ['.stillRow', '.picture', '.picture img', '.stillText']) {
      expect(rule(css, cls)).not.toMatch(/position:|margin(?:-top)?: -/)
    }
    // Each line stays on one line, cut with an ellipsis.
    const lines = ['.stillCaption', '.stillState'].map((cls) => rule(css, cls))
    for (const line of lines) {
      expect(line).toMatch(/white-space: nowrap;/)
      expect(line).toMatch(/text-overflow: ellipsis;/)
      expect(line).toMatch(/overflow: hidden;/)
    }
    // Both lines fit the body at each Windows scale, even with each rounded up to a whole
    // device pixel and the body rounded down.
    const [caption, state] = lines.map((line) => px(line, 'line-height'))
    for (const scale of [1, 1.25, 1.5]) {
      const used = Math.ceil((caption ?? 0) * scale) + Math.ceil((state ?? 0) * scale)
      expect(used).toBeLessThanOrEqual(Math.floor(body * scale))
    }
  })
})
