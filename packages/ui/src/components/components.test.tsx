// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Gallery } from '../gallery/Gallery.tsx'
import { cssVariables, tokens, type Family } from '../tokens.ts'
import { Button } from './Button.tsx'
import { Dial } from './Dial.tsx'
import { ProgressBar } from './ProgressBar.tsx'
import { Slider } from './Slider.tsx'
import { Sparkline, sparkPoints } from './Sparkline.tsx'
import { formatAge, StaleBadge } from './StaleBadge.tsx'
import { Stat } from './Stat.tsx'
import { Swatches } from './Swatches.tsx'
import { Toggle } from './Toggle.tsx'
import * as ui from '../index.ts'
import { WidgetFamilyOverride, WidgetFrame } from './WidgetFrame.tsx'

afterEach(cleanup)

describe('WidgetFrame', () => {
  it('sets the family for everything inside and names the window', () => {
    render(
      <WidgetFrame family="panel" title="Weight" subtitle="Updated now">
        <Stat label="Current" value="172.4" unit="lb" />
      </WidgetFrame>,
    )
    const window = screen.getByRole('region', { name: 'Weight' })
    expect(window.closest('[data-wb-family]')?.getAttribute('data-wb-family')).toBe('panel')
    expect(screen.getByRole('heading', { name: 'Weight' })).toBeTruthy()
    expect(screen.getByText('172.4')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('draws no pin, no drag handle and no arranging cover, compact or not (#727)', () => {
    const { container } = render(
      <>
        <WidgetFrame family="glass" title="Usage" actions={<Button>Refresh</Button>}>
          <Button>Inside</Button>
        </WidgetFrame>
        <WidgetFrame family="panel" title="Zorbulon" compact={{ value: '42', state: 'Quiet' }}>
          <Button>Inside</Button>
        </WidgetFrame>
      </>,
    )
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Refresh',
      'Inside',
      'Inside',
    ])
    const chrome = container.querySelectorAll('[data-wb-drag-handle], [data-testid], [title]')
    expect(chrome).toHaveLength(0)
    const css = readFileSync(join(import.meta.dirname, 'WidgetFrame.module.css'), 'utf8')
    expect(css).not.toMatch(/cursor: move|\.pin\b|\.pinned|\.movable|\.arranging/)
  })

  it('draws the body whole, with one header, whatever its compact line says (#793)', () => {
    const markup = (compact: boolean) => {
      const html = render(
        <WidgetFrame
          family="glass"
          title="Zorbulon"
          subtitle="Echoes through core"
          {...(compact ? { compact: { value: '42', state: 'Quiet', tone: 'good' as const } } : {})}
        >
          <p>The body</p>
        </WidgetFrame>,
      ).container.innerHTML
      cleanup()
      return html
    }
    // The compact line changes nothing drawn: no fold, no line, no second header.
    expect(markup(true)).toBe(markup(false))
    render(
      <WidgetFrame family="glass" title="Zorbulon" subtitle="Echoes through core" compact={{}}>
        <p>The body</p>
      </WidgetFrame>,
    )
    const headers = document.querySelectorAll('header')
    expect(headers).toHaveLength(1)
    expect(headers[0]?.textContent).toBe('ZorbulonEchoes through core')
    expect(screen.getByText('The body')).toBeTruthy()
    const css = readFileSync(join(import.meta.dirname, 'WidgetFrame.module.css'), 'utf8')
    expect(css).not.toMatch(/\.line\b|\.dot\b|\.fade\b|@keyframes/)
  })
})

describe('the design system’s index (#727)', () => {
  it('exports no pin, lever, window chrome or scene art', () => {
    for (const name of [
      'LockPin',
      'Lever',
      'WidgetChromeContext',
      'SCENE_LAYERS',
      'SCENE_FRAMES',
      'ART_SLOTS',
      'useArtSlots',
    ]) {
      expect(ui, name).not.toHaveProperty(name)
    }
    // The portal glyphs stay; of the compact line, only the SDK's shared state words (#793).
    expect(ui).toHaveProperty('OrbGlyph')
    expect(
      Object.keys(ui)
        .filter((k) => /compact/i.test(k))
        .sort(),
    ).toEqual(['COMPACT_STATE_TEXT', 'COMPACT_STATE_TONE'])
  })
})

describe('Toggle', () => {
  it('is a switch that reports the new state', async () => {
    const onChange = vi.fn()
    const { rerender } = render(<Toggle label="Desk" checked={false} onChange={onChange} />)
    const sw = screen.getByRole('switch', { name: 'Desk' })
    expect(sw.getAttribute('aria-checked')).toBe('false')
    await userEvent.click(sw)
    expect(onChange).toHaveBeenLastCalledWith(true)

    rerender(<Toggle label="Desk" checked onChange={onChange} disabled />)
    await userEvent.click(sw)
    expect(onChange).toHaveBeenCalledOnce()
  })
})

describe('Swatches', () => {
  const options = [
    ['Red', '#ff0000'],
    ['Blue', '#0040ff'],
  ] as const

  it('presses the saved colour and picks another on a click', async () => {
    const onPick = vi.fn()
    render(<Swatches label="Lamp colour" value="#FF0000" options={options} onPick={onPick} />)
    const row = screen.getByRole('group', { name: 'Lamp colour' })
    expect(row.querySelectorAll('button')).toHaveLength(2)
    expect(screen.getByRole('button', { name: 'Red' }).getAttribute('aria-pressed')).toBe('true')
    await userEvent.click(screen.getByRole('button', { name: 'Red' }))
    expect(onPick).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Blue' }))
    expect(onPick).toHaveBeenCalledWith('#0040ff')
  })

  it('shows a saved colour outside the list as one more swatch, and picks nothing disabled', async () => {
    const onPick = vi.fn()
    render(
      <Swatches label="Lamp colour" value="#123456" options={options} onPick={onPick} disabled />,
    )
    const saved = screen.getByRole('button', { name: 'Saved colour' })
    expect(saved.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: 'Red' }).getAttribute('aria-pressed')).toBe('false')
    await userEvent.click(screen.getByRole('button', { name: 'Blue' }))
    expect(onPick).not.toHaveBeenCalled()
  })
})

describe('Slider', () => {
  // Arrow-key stepping is the browser's own range behaviour, which jsdom doesn't run; what is
  // ours is reporting the value when a drag or key press ends.
  it('commits the value when the pointer or key is released', () => {
    const onCommit = vi.fn()
    render(<Slider label="Brightness" value={40} onChange={() => undefined} onCommit={onCommit} />)
    const slider = screen.getByRole('slider', { name: 'Brightness' })
    expect((slider as HTMLInputElement).value).toBe('40')
    fireEvent.pointerUp(slider)
    fireEvent.keyUp(slider, { key: 'ArrowRight' })
    expect(onCommit.mock.calls).toEqual([[40], [40]])
  })

  it('reports a typed value', () => {
    const onChange = vi.fn()
    render(<Slider label="Brightness" value={40} onChange={onChange} />)
    fireEvent.change(screen.getByRole('slider'), { target: { value: '72' } })
    expect(onChange).toHaveBeenCalledWith(72)
  })
})

describe('ProgressBar and Dial', () => {
  it('expose their value as a meter, clamped, and nothing when there is none', () => {
    render(
      <>
        <ProgressBar label="5-hour" value={140} valueText="all" />
        <ProgressBar label="Weekly" value={null} />
        <Dial label="Recovery" fraction={0.824} display="82%" tone="good" />
        <Dial label="Stress" fraction={null} display="--" />
      </>,
    )
    expect(screen.getByRole('meter', { name: '5-hour' }).getAttribute('aria-valuenow')).toBe('100')
    expect(screen.getByRole('meter', { name: 'Weekly' }).hasAttribute('aria-valuenow')).toBe(false)
    expect(screen.getByRole('meter', { name: 'Recovery' }).getAttribute('aria-valuenow')).toBe('82')
    expect(screen.getByRole('meter', { name: 'Stress' }).hasAttribute('aria-valuenow')).toBe(false)
  })

  it('pick v0.1’s usage colour from the level unless told otherwise', () => {
    render(
      <>
        <ProgressBar label="low" value={12} />
        <ProgressBar label="forced" value={12} tone="info" />
      </>,
    )
    const fill = (name: string) =>
      (screen.getByRole('meter', { name }).firstElementChild as HTMLElement).style.background
    expect(fill('low')).toContain('--wb-tone-bad')
    expect(fill('forced')).toContain('--wb-tone-info')
  })
})

describe('Sparkline', () => {
  it('maps the lowest value to the bottom and spreads points evenly', () => {
    const pts = sparkPoints([10, 20, 15], 104, 34)
    expect(pts).toEqual([
      [2, 32],
      [52, 2],
      [102, 17],
    ])
    expect(sparkPoints([5, 5], 100, 30).map((p) => p[1])).toEqual([15, 15])
    expect(sparkPoints([], 100, 30)).toEqual([])
  })

  it('is an image with a label, and draws a dashed baseline without enough data', () => {
    const { container } = render(<Sparkline label="Weight, flat" values={[1]} />)
    expect(screen.getByRole('img', { name: 'Weight, flat' })).toBeTruthy()
    expect(container.querySelector('polyline')).toBeNull()
    expect(container.querySelector('line')).not.toBeNull()
  })
})

describe('StaleBadge', () => {
  const now = new Date('2026-11-02T12:00:00Z')
  const ago = (min: number) => new Date(now.getTime() - min * 60_000)

  it('formats ages', () => {
    expect([0.5, 5, 59, 60, 47 * 60, 48 * 60].map((m) => formatAge(m * 60_000))).toEqual([
      'just now',
      '5 min',
      '59 min',
      '1 h',
      '47 h',
      '2 d',
    ])
  })

  it('stays hidden while fresh, and says why otherwise', () => {
    const hour = 3_600_000
    const { rerender, container } = render(
      <StaleBadge updatedAt={ago(10)} staleAfterMs={hour} now={now} />,
    )
    expect(container.textContent).toBe('')
    rerender(<StaleBadge updatedAt={ago(180)} staleAfterMs={hour} now={now} />)
    expect(screen.getByRole('status').textContent).toBe('Stale · 3 h old')
    rerender(<StaleBadge updatedAt={null} staleAfterMs={hour} now={now} />)
    expect(screen.getByRole('status').textContent).toBe('No data yet')
    rerender(<StaleBadge updatedAt={ago(10)} staleAfterMs={hour} offline now={now} />)
    expect(screen.getByRole('status').textContent).toBe('Offline · 10 min old')
    // Offline is one neutral state, and never "just now old" (#860).
    expect(screen.getByRole('status').style.color).toBe('var(--wb-tone-neutral-to)')
    rerender(<StaleBadge updatedAt={ago(0.5)} staleAfterMs={hour} offline now={now} />)
    expect(screen.getByRole('status').textContent).toBe('Offline')
  })
})

describe('Button', () => {
  it('never submits a form by accident', () => {
    render(<Button>Save</Button>)
    expect(screen.getByRole('button', { name: 'Save' }).getAttribute('type')).toBe('button')
  })
})

describe('Gallery', () => {
  it('renders every section with made-up data', () => {
    render(<Gallery />)
    for (const name of ['Weight', 'Glass family', 'Panel family', 'Console family']) {
      expect(screen.getByRole('region', { name })).toBeTruthy()
    }
    // Lights and WHOOP show twice: as their plugin draws them, and in the console.
    for (const name of ['Lights', 'WHOOP']) {
      const families = screen
        .getAllByRole('region', { name })
        .map((r) => r.closest('[data-wb-family]')?.getAttribute('data-wb-family'))
      expect(families).toContain('console')
    }
  })
})

describe('WidgetFamilyOverride (#693)', () => {
  const familyOf = (name: string) =>
    screen.getByRole('region', { name }).closest('[data-wb-family]')?.getAttribute('data-wb-family')

  it('gives a frame the page’s family over its own', () => {
    render(
      <WidgetFamilyOverride value="console">
        <WidgetFrame family="glass" title="Zorbulon">
          x
        </WidgetFrame>
      </WidgetFamilyOverride>,
    )
    expect(familyOf('Zorbulon')).toBe('console')
  })

  it('leaves the frame’s own family when no page sets one', () => {
    render(
      <WidgetFrame family="glass" title="Zorbulon">
        x
      </WidgetFrame>,
    )
    expect(familyOf('Zorbulon')).toBe('glass')
  })
})

describe('the console family’s numbers (#693)', () => {
  /** Every rule of a stylesheet, comments dropped, as its selectors and declarations. */
  const rules = (file: string) =>
    [
      ...readFileSync(new URL(file, import.meta.url), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .matchAll(/([^{}]+)\{([^}]*)\}/g),
    ].map((m) => ({ selectors: (m[1] ?? '').split(',').map((s) => s.trim()), body: m[2] ?? '' }))

  /**
   * The value a property computes to for a class in a family. A family rule outranks the plain
   * class whatever the file order (its selector is more specific); within each, the last wins.
   */
  const computed = (file: string, cls: string, family: Family, prop: string) => {
    let plain: string | undefined
    let own: string | undefined
    const declared = (body: string) =>
      new RegExp(`(?:^|;|\\s)${prop}:\\s*([^;]+);`).exec(body)?.[1]?.trim()
    for (const { selectors, body } of rules(file)) {
      if (selectors.includes(cls)) plain = declared(body) ?? plain
      if (selectors.includes(`[data-wb-family='${family}'] ${cls}`)) own = declared(body) ?? own
    }
    const vars = cssVariables(family)
    return (own ?? plain)?.replace(
      /^var\((--wb-[\w-]+)\)$/,
      (_, name: string) => vars[name] ?? name,
    )
  }

  it.each([
    ['a Stat value', './Stat.module.css', '.value'],
    ['a progress value', './ProgressBar.module.css', '.value'],
    ['a chart axis label', '../charts/Charts.module.css', '.axis'],
    ['a number in a body’s own text (Num, #751)', './Num.module.css', '.num'],
  ])('sets %s in the number face with tabular figures', (_, file, cls) => {
    expect(computed(file, cls, 'console', 'font-family')).toBe(tokens.console.font.number)
    expect(computed(file, cls, 'console', 'font-variant-numeric')).toBe('tabular-nums')
  })

  it('leaves glass’s Stat value in glass’s own face, without tabular figures', () => {
    expect(computed('./Stat.module.css', '.value', 'glass', 'font-family')).toBe(
      tokens.glass.font.number,
    )
    expect(computed('../charts/Charts.module.css', '.axis', 'glass', 'font-variant-numeric')).toBe(
      undefined,
    )
  })
})
