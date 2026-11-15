// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Glance } from './Glance.tsx'
import { glanceStateOf, type GlanceState } from './state.ts'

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
  needsSetup: () => ['Needs setup', `Set up ${PORTAL}`, 'Open Settings in the hub'],
  failing: () => ['Not responding', `${PORTAL} unavailable`, `Open ${PORTAL} for details`],
  empty: (shape) => [
    'No data yet',
    { line: 'No data yet', still: 'No recent events', due: 'No meal planned' }[shape] ??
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
