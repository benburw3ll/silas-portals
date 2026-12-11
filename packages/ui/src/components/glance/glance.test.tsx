// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Glance } from './Glance.tsx'
import { glanceStateOf, type GlanceState } from './state.ts'
import { isFigure, shortenWords } from './text.tsx'

afterEach(cleanup)

const RECT = { width: 356, height: 120 }
const NOW = new Date('2026-01-01T12:00:00Z')
const BEFORE = new Date('2026-01-01T11:55:00Z')
const PORTAL = 'Example Portal'

const PAYLOADS = {
  line: { value: '3', state: 'notes today', tone: 'good' },
  still: { blob: 'a'.repeat(64), caption: 'A Zorbulon, invented', state: 'Still' },
  graph: {
    points: [
      { at: '2026-01-01', value: 1 },
      { at: '2026-01-02', value: 3 },
    ],
    value: '4 notes',
    change: 'this week',
  },
  due: { title: 'Polish the Zorbulon', at: null, state: 'Due' },
} as const
const SHAPES = ['line', 'still', 'graph', 'due'] as const

function slot(shape: (typeof SHAPES)[number], state: GlanceState, extra = {}) {
  render(
    <Glance
      shape={shape}
      state={state}
      payload={PAYLOADS[shape]}
      portalName={PORTAL}
      rect={RECT}
      updatedAt={BEFORE}
      now={NOW}
      {...extra}
    />,
  )
  return screen.getByRole('region', { name: new RegExp(`^${PORTAL}: `) })
}

/** The designer's words for each state and shape (desktop-scene.md section 5, the matrix). */
const WORDS: Record<'needsSetup' | 'failing' | 'empty', (shape: string) => string[]> = {
  needsSetup: () => ['Needs setup', `Set up ${PORTAL}`, 'Its steps are on its page in the hub'],
  failing: () => ['Not responding', `${PORTAL} unavailable`, `Open ${PORTAL} for details`],
  empty: (shape) => [
    'No data yet',
    { line: 'No data yet', still: 'No recent events', due: 'Nothing coming up' }[shape] ??
      'No measurements yet',
  ],
}

describe('glance renderers', () => {
  for (const shape of SHAPES) {
    it(`${shape}: every state keeps the rect and says its words`, () => {
      for (const state of ['needsSetup', 'failing', 'empty'] as const) {
        const el = slot(shape, state)
        expect(el.style.width).toBe('356px')
        expect(el.style.height).toBe('120px')
        expect(el.dataset.glanceShape).toBe(shape)
        for (const words of WORDS[state](shape))
          expect(within(el).getAllByText(words).length).toBeGreaterThan(0)
        // A state never draws the view's content.
        expect(el.textContent).not.toContain('Zorbulon')
        cleanup()
      }
      const off = slot(shape, 'offline')
      expect(off.style.height).toBe('120px')
      expect(within(off).getByRole('status').textContent).toBe('Offline · 5 min old')
      expect(off.textContent).toContain(shape === 'still' ? 'Camera offline' : `${PORTAL} offline`)
      expect(off.textContent).toContain(
        shape === 'still' ? 'Last live state is not shown as current' : 'not shown as current',
      )
      expect(off.querySelector('img')).toBeNull()
    })
  }

  it("says an empty view's own next step, or only its headline when it declares none (#838)", () => {
    const plain = slot('line', 'empty')
    expect(plain.querySelector('p:nth-of-type(1)')?.textContent).toBe('No data yet')
    expect(plain.textContent).not.toMatch(/add some|Open /)
    expect([...plain.querySelectorAll('p')].map((p) => p.textContent)).toEqual(['No data yet', ''])
    cleanup()
    const own = slot('graph', 'empty', { emptyLine: 'Log a zorb to start the trend' })
    expect([...own.querySelectorAll('p')].map((p) => p.textContent)).toEqual([
      'No measurements yet',
      'Log a zorb to start the trend',
    ])
    expect(own.style.height).toBe('120px')
  })

  it('draws each shape ready', () => {
    expect(slot('line', 'ready').textContent).toContain('3notes today')
    cleanup()
    const still = slot('still', 'ready', { src: 'blob:invented' })
    expect(within(still).getByRole('img', { name: 'A Zorbulon, invented' })).toBeTruthy()
    expect(still.textContent).toContain('Ready')
    cleanup()
    const graph = slot('graph', 'ready')
    expect(within(graph).getByRole('img', { name: /4 notes, this week/ })).toBeTruthy()
    cleanup()
    expect(slot('due', 'ready').textContent).toContain('Polish the Zorbulon')
  })

  it('a still that fails to load shows the empty thumbnail, not its alt text', () => {
    const still = slot('still', 'ready', { src: 'blob:invented' })
    const img = within(still).getByRole('img', { name: 'A Zorbulon, invented' })
    fireEvent.error(img)
    expect(still.querySelector('img')).toBeNull()
    expect(still.querySelector('[aria-hidden]')).not.toBeNull()
    // The caption stays beside the box.
    expect(still.textContent).toContain('A Zorbulon, invented')
  })

  it('a line view: a figure in the number face, a sentence in the UI face on two lines at most, whole on hover (#749)', async () => {
    // A figure beside its state, as the compact line.
    const figure = slot('line', 'ready')
    expect(figure.querySelector('[data-text]')?.getAttribute('data-text')).toBe('figure')
    expect(figure.textContent).toContain('3notes today')
    cleanup()
    const sentence = 'Polished 2 of 5 Zorbulons since breakfast, as last seen.'
    const el = slot('line', 'ready', { payload: { value: sentence, state: '', tone: 'neutral' } })
    const line = el.querySelector('[data-text="sentence"]')
    const text = line?.querySelector('span[title]')
    expect(text?.getAttribute('title')).toBe(sentence)
    expect(text?.textContent).toBe(sentence)
    // Only the numbers inside it in the number face.
    expect([...(text?.querySelectorAll('span') ?? [])].map((s) => s.textContent)).toEqual([
      '2',
      '5',
    ])
    // Nothing in the tile sets a width past the rect's (jsdom lays nothing out).
    const widths = [...el.querySelectorAll<HTMLElement>('[style]')].map((n) =>
      Number.parseFloat(n.style.width || '0'),
    )
    expect(Math.max(0, ...widths)).toBeLessThanOrEqual(RECT.width)
    // The sheet's rule for a sentence: two lines, cut between words, never nowrap.
    const css = await readFile(join(import.meta.dirname, 'Glance.module.css'), 'utf8')
    const rule = (selector: string) =>
      css
        .split('}')
        .find((block) => block.includes(`\n${selector} {`))
        ?.split('{')[1] ?? ''
    for (const cls of ['.sentence', '.lineState']) {
      expect(rule(cls)).toMatch(/-webkit-line-clamp: 2/)
      expect(rule(cls)).not.toMatch(/nowrap|text-overflow/)
    }
  })

  it('an urgent event is plain, in the bad tone, with its one link', () => {
    for (const shape of ['still', 'due'] as const) {
      const open = vi.fn()
      const el = slot(shape, 'urgent', { onOpenLive: open })
      expect(el.textContent).toContain('Live event')
      expect(el.textContent).toContain('Someone at the front door')
      // The chip's dot, in the `bad` tone.
      expect(el.querySelector('header [style]')?.getAttribute('style')).toContain('--wb-tone-bad)')
      expect(within(el).getAllByRole('button')).toHaveLength(1)
      fireEvent.click(within(el).getByRole('button', { name: 'Open live view' }))
      expect(open).toHaveBeenCalledOnce()
      expect(el.style.width).toBe('356px')
      cleanup()
    }
  })

  it('rings: each a gauge filled by its fraction, with its value and label (ADR-0048)', () => {
    const rings = [
      { label: 'Shine', value: '72%', fraction: 0.72, tone: 'good' as const },
      { label: 'Wobble', value: '--', fraction: null, tone: 'neutral' as const },
    ]
    render(
      <Glance
        shape="rings"
        state="ready"
        payload={{ rings }}
        portalName={PORTAL}
        rect={RECT}
        updatedAt={BEFORE}
      />,
    )
    const meters = screen.getAllByRole('meter')
    expect(meters.map((m) => m.getAttribute('aria-label'))).toEqual(['Shine: 72%', 'Wobble: --'])
    expect(meters[0]?.getAttribute('aria-valuenow')).toBe('72')
    expect(meters[1]?.hasAttribute('aria-valuenow')).toBe(false)
    cleanup()
    // No rings at all reads as empty, in the shape's own words.
    expect(glanceStateOf({ shape: 'rings', state: 'ready', payload: { rings: [] } }, 'rings')).toBe(
      'empty',
    )
  })
})

describe('the words of a line (#749)', () => {
  it('tells a figure from a sentence', () => {
    for (const v of ['3', '182.4 lb', '12 notes', '3:05 PM', '--', '−0.6 lb', '+2']) {
      expect(isFigure(v), v).toBe(true)
    }
    for (const v of ['Ready', 'Example 02', '7 of 10 done', 'Lights on in 2 rooms, as seen.']) {
      expect(isFigure(v), v).toBe(false)
    }
  })

  it('shortens between words, never inside one, and leaves what fits alone', () => {
    const s = 'Polished 2 of 5 Zorbulons since breakfast, as last seen.'
    expect(shortenWords(s, 26)).toBe('Polished 2 of 5 Zorbulons…')
    expect(shortenWords(s, 32)).toBe('Polished 2 of 5 Zorbulons since…')
    expect(shortenWords(s, 100)).toBe(s)
    expect(shortenWords('Ready', 26)).toBe('Ready')
    // A first word longer than the room stays whole; a cut never ends on a comma.
    expect(shortenWords('Zorbulonification pending now', 10)).toBe('Zorbulonification…')
    expect(shortenWords('Polished 2 of 5 Zorbulons since breakfast, as last seen.', 44)).toBe(
      'Polished 2 of 5 Zorbulons since breakfast…',
    )
  })
})

describe('glanceStateOf', () => {
  const line = (state: string) => ({ value: '--', state, tone: 'neutral' })
  it('reads core’s stand-in line as the state, keeping the view’s shape', () => {
    expect(
      glanceStateOf({ shape: 'line', state: 'needs-setup', payload: line('x') }, 'graph'),
    ).toBe('needsSetup')
    expect(
      glanceStateOf({ shape: 'line', state: 'ready', payload: line('Not responding') }, 'still'),
    ).toBe('failing')
    expect(
      glanceStateOf({ shape: 'line', state: 'ready', payload: line('No data yet') }, 'due'),
    ).toBe('empty')
    expect(glanceStateOf({ shape: 'line', state: 'ready', payload: PAYLOADS.line }, 'line')).toBe(
      'ready',
    )
  })
  it('finds an urgent event, a missing still and an empty graph', () => {
    const urgent = { ...PAYLOADS.due, state: 'Live event' }
    expect(glanceStateOf({ shape: 'due', state: 'ready', payload: urgent }, 'due')).toBe('urgent')
    const none = { ...PAYLOADS.still, blob: null }
    expect(glanceStateOf({ shape: 'still', state: 'ready', payload: none }, 'still')).toBe('empty')
    const flat = { ...PAYLOADS.graph, points: [] }
    expect(glanceStateOf({ shape: 'graph', state: 'ready', payload: flat }, 'graph')).toBe('empty')
  })
})
