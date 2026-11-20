// @vitest-environment jsdom
// The Physique widget against a mock core, with synthetic data and a 1-pixel image.
import { cleanup, render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { COMPACT_STATE_TEXT, WidgetCompactContext, WidgetPageContext } from '@silas/ui'
import { afterEach, describe, expect, it } from 'vitest'
import type { z } from 'zod'
import {
  addCheckin,
  CATEGORIES,
  consent,
  CONSENT_VERSION,
  dashboard,
  judge,
  photo,
  type Dashboard,
} from '../contract.ts'
import Widget, { APPEARANCE_OFF_LINE, focusFor, scoreTone } from '../ui/index.tsx'

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
})

const ID = 'a'.repeat(64)
const pic = (name: string) => ({ name, original: ID, view: null, thumb: null })

function data(over: Partial<z.input<typeof Dashboard>> = {}): z.input<typeof Dashboard> {
  return {
    unit: 'lb',
    appearance: { on: false, windowSet: false, latest: null, history: [] },
    checkins: [
      {
        index: 0,
        date: '2026-02-20',
        weight: 182,
        note: '',
        status: 'reviewed',
        scores: {
          'Shoulders/arms': 8,
          Chest: 6,
          'Back width': 5,
          Midsection: 4,
          Grooming: 6,
          Overall: 6,
        },
        focus: ['Area one', 'Area two', 'Area three'],
        photos: [],
        advice: {
          physique_notes: ['A synthetic note.'],
          priorities: ['Area one'],
          vs_inspiration: [],
          grooming: [],
          fashion: [],
          refs_used: 0,
          ref_note: null,
        },
        judgedAt: '2026-02-20T08:00:00.000-06:00',
        model: 'claude-sonnet-5-5',
      },
      {
        index: 1,
        date: '2026-03-01',
        weight: 181.4,
        note: 'Week one',
        status: 'pending review',
        scores: null,
        focus: null,
        photos: [pic('20260301-070000-1.jpg'), pic('20260301-070000-2.jpg')],
        advice: null,
        judgedAt: null,
        model: null,
      },
    ],
    defaultFocus: ['Focus A', 'Focus B', 'Focus C'],
    inspiration: [
      {
        id: 'i1',
        label: 'Look A',
        note: '',
        addedAt: '2026-03-02T09:00:00.000-06:00',
        photo: pic('i1.png'),
      },
    ],
    compare: true,
    prompt: 'A synthetic prompt.',
    defaultPrompt: 'The default prompt.',
    consent: { given: false, version: CONSENT_VERSION, at: null },
    ...over,
  }
}

/** A 1x1 transparent PNG, made up here. */
const PIXEL =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

/** The fourteenth check-in, judged, with four photos and a weight. */
function judged(): z.input<typeof Dashboard> {
  const base = data()
  const [first] = base.checkins
  if (first === undefined) throw new Error('the fixture has a check-in')
  return {
    ...base,
    checkins: [
      {
        ...first,
        index: 13,
        status: 'reviewed',
        date: '2026-03-01',
        photos: ['A', 'B', 'C', 'D'].map((x) => pic(`Pose ${x}.jpg`)),
        scores: {
          'Shoulders/arms': 8.2,
          Chest: 6.4,
          'Back width': 5.1,
          Midsection: 4.3,
          Grooming: 7,
          Overall: 7.8,
        },
      },
    ],
  }
}

function show(mock: MockCore, compact = false, page = false) {
  mock.handle(photo, () => ({ type: 'image/png', data: PIXEL }))
  client = mock.client({ plugin: 'physique' })
  const widget = (
    <CoreProvider client={client}>
      <Widget />
    </CoreProvider>
  )
  render(
    page ? (
      <WidgetPageContext.Provider value={{ page: true }}>{widget}</WidgetPageContext.Provider>
    ) : compact ? (
      <WidgetCompactContext.Provider
        value={{ setting: 'on', defaultOn: true, expanded: false, reducedMotion: true }}
      >
        {widget}
      </WidgetCompactContext.Provider>
    ) : (
      widget
    ),
  )
}

const showCompact = (mock: MockCore) => {
  show(mock, true)
}

describe('the Physique widget', () => {
  it('shows the latest check-in: pending scores, the judged focus so far, the photos and the note', async () => {
    show(new MockCore().handle(dashboard, () => data()))
    await screen.findByText('Check-in #2 · Sunday · scores pending')
    // Unjudged: the Overall is "--" and every other category is a neutral "pending" chip.
    expect(screen.getByLabelText('Overall pending').textContent).toBe('--/10')
    const chips = within(screen.getByRole('list', { name: 'Part scores' })).getAllByRole('listitem')
    expect(chips.map((c) => c.textContent)).toEqual(
      CATEGORIES.filter((c) => c !== 'Overall').map((c) => `${c} pending`),
    )
    expect(chips.every((c) => c.dataset.tone === 'neutral')).toBe(true)
    // The newest judged focus up to this check-in, as v0.1 shows it (under More).
    expect(screen.getByText('Area one')).toBeTruthy()
    expect(await screen.findAllByRole('img', { name: /20260301-070000-\d\.jpg/ })).toHaveLength(2)
    expect(screen.getByText('“Week one”')).toBeTruthy()
    expect(screen.getByText('-0.6 lb since 2026-02-20')).toBeTruthy()
    // The rest waits under one More fold, closed by default.
    const more = screen.getByText('More').closest('details')
    expect(more?.open).toBe(false)
    expect(more?.textContent).toContain('Top 3 focus')
  })

  it('a judged check-in with three photos: three named tiles, the Overall big and a toned chip per part', async () => {
    show(new MockCore().handle(dashboard, () => judged()))
    await screen.findByText('Check-in #14 · Sunday')
    const tiles = within(await screen.findByRole('group', { name: 'Photos' }))
    // Only the first three in the body; the fourth waits under More's "More photos".
    expect((await tiles.findAllByRole('img')).map((i) => i.getAttribute('alt'))).toEqual([
      'Pose A.jpg',
      'Pose B.jpg',
      'Pose C.jpg',
    ])
    expect(tiles.getByText('Pose A.jpg').tagName).toBe('FIGCAPTION')
    const overall = screen.getByLabelText('Overall 7.8 out of 10')
    expect(overall.querySelector('[data-tone]')?.getAttribute('data-tone')).toBe('info')
    const chips = within(screen.getByRole('list', { name: 'Part scores' })).getAllByRole('listitem')
    expect(chips.map((c) => [c.textContent, c.dataset.tone])).toEqual([
      ['Shoulders/arms 8.2', 'good'],
      ['Chest 6.4', 'info'],
      ['Back width 5.1', 'warn'],
      ['Midsection 4.3', 'bad'],
      ['Grooming 7.0', 'info'],
    ])
    // A click enlarges a tile in place.
    await userEvent.click(tiles.getByRole('img', { name: 'Pose B.jpg' }))
    expect(screen.getByRole('dialog', { name: 'Pose B.jpg' })).toBeTruthy()
  })

  it('a check-in without photos shows one "No photos" tile', async () => {
    const d = judged()
    show(
      new MockCore().handle(dashboard, () => ({
        ...d,
        checkins: d.checkins.map((c) => ({ ...c, photos: [] })),
      })),
    )
    expect(await screen.findByText('No photos')).toBeTruthy()
    expect(screen.queryAllByRole('img')).toHaveLength(0)
  })

  it('no fixed width in the body passes the 340 px column, and the chips wrap', async () => {
    show(new MockCore().handle(dashboard, () => judged()))
    await screen.findByText('Check-in #14 · Sunday')
    // jsdom has no layout, so this checks the fixed widths: none passes the frame's 340 px, and
    // the chips' row wraps.
    const [section] = screen.getAllByRole('region', { name: 'Physique' })
    const widths = [...(section?.querySelectorAll<HTMLElement>('[style]') ?? [])]
      .map((el) => el.style.width)
      .filter((w) => w.endsWith('px'))
      .map((w) => Number.parseFloat(w))
    expect(widths[0]).toBe(340)
    expect(Math.max(...widths)).toBeLessThanOrEqual(340)
    expect(screen.getByRole('list', { name: 'Part scores' }).style.flexWrap).toBe('wrap')
  })

  it('the compact line: the latest Overall and its check-in, "--" before the first', async () => {
    showCompact(new MockCore().handle(dashboard, () => judged()))
    expect(await screen.findByText('7.8')).toBeTruthy()
    expect(screen.getByText('Check-in #14 · Sunday')).toBeTruthy()
    expect(screen.queryAllByRole('img')).toHaveLength(0) // photos stay in the body
    cleanup()
    client?.close()
    showCompact(new MockCore().handle(dashboard, () => data({ checkins: [] })))
    expect(await screen.findByText(COMPACT_STATE_TEXT.empty)).toBeTruthy()
    expect(screen.getByText('--')).toBeTruthy()
    cleanup()
    client?.close()
    // An unjudged latest check-in: no score yet.
    showCompact(new MockCore().handle(dashboard, () => data()))
    expect(await screen.findByText('Check-in #2 · Sunday · scores pending')).toBeTruthy()
    expect(screen.getByText('--')).toBeTruthy()
  })

  it('asks for consent before the first Judge me, then judges', async () => {
    const calls: string[] = []
    let given = false
    const mock = new MockCore()
      .handle(dashboard, () => data({ consent: { given, version: CONSENT_VERSION, at: null } }))
      .handle(consent, (input) => {
        calls.push(`consent:${String(input.given)}`)
        given = input.given
        return { given: input.given, version: CONSENT_VERSION }
      })
      .handle(judge, (input) => {
        calls.push(`judge:${String(input.index)}`)
        return { model: 'claude-sonnet-5-5', refsUsed: 1, refNote: null, usd: 0.04 }
      })
    show(mock)
    await userEvent.click(await screen.findByRole('button', { name: 'Judge me' }))
    expect(screen.getByText('Send photos to Claude?')).toBeTruthy()
    expect(screen.getByText(/this one has 2/)).toBeTruthy()
    expect(calls).toEqual([])
    await userEvent.click(screen.getByRole('button', { name: 'I agree, judge me' }))
    await screen.findByText('Judged by claude-sonnet-5-5 vs 1 inspiration photo(s).')
    expect(calls).toEqual(['consent:true', 'judge:1'])
  })

  it('sends nothing when the owner says not now', async () => {
    const calls: string[] = []
    const mock = new MockCore()
      .handle(dashboard, () => data())
      .handle(judge, () => {
        calls.push('judge')
        return { model: 'm', refsUsed: 0, refNote: null, usd: 0 }
      })
    show(mock)
    await userEvent.click(await screen.findByRole('button', { name: 'Judge me' }))
    await userEvent.click(screen.getByRole('button', { name: 'Not now' }))
    expect(calls).toEqual([])
    expect(screen.getByRole('button', { name: 'Judge me' })).toBeTruthy()
  })

  it('adds a check-in with a weight, and says what is missing first', async () => {
    const added: unknown[] = []
    const mock = new MockCore()
      .handle(dashboard, () => data())
      .handle(addCheckin, (input) => {
        added.push(input)
        return { index: 2, photos: 0 }
      })
    show(mock)
    await userEvent.click(await screen.findByRole('button', { name: '+ Add check-in' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save check-in' }))
    expect(screen.getByRole('alert').textContent).toBe('Add photos or a weight')
    await userEvent.type(screen.getByLabelText('Weight (lb)'), '180.6')
    await userEvent.click(screen.getByRole('button', { name: 'Save check-in' }))
    await screen.findByText('Check-in saved.')
    expect(added).toEqual([{ weight: 180.6, note: '', photos: [] }])
  })
})

describe('helpers', () => {
  it.each([
    [8, 'good'],
    [6, 'info'],
    [5, 'warn'],
    [4.9, 'bad'],
  ] as const)('score %s is %s', (v, t) => {
    expect(scoreTone(v)).toBe(t)
  })

  it('focus falls back to the default before any judgement', () => {
    const d = data()
    const parsed = { ...d, checkins: d.checkins.map((c) => ({ ...c, focus: null })) }
    expect(focusFor(parsed as never, 1)).toEqual(['Focus A', 'Focus B', 'Focus C'])
  })
})

describe('the appearance check section (#688)', () => {
  const looks = (): z.input<typeof Dashboard> =>
    data({
      appearance: {
        on: true,
        windowSet: true,
        latest: {
          id: 3,
          weekOf: '2026-11-30',
          state: 'answered',
          askedAt: '2026-12-03T15:00:00.000Z',
          answeredAt: '2026-12-03T15:01:00.000Z',
          photo: pic('20261203-160100.jpg'),
          scores: { hair: 6, facial_hair: 8, skin: 7, clothes_fit: 5, posture: 4, overall: 7 },
          notes: ['A synthetic note.'],
          doNext: ['Synthetic item C'],
          previous: [
            { item: 'Synthetic item A', state: 'done' },
            { item: 'Synthetic item B', state: 'not_done' },
          ],
          judgedAt: '2026-12-03T15:01:30.000Z',
        },
        history: [
          { id: 3, weekOf: '2026-11-30', state: 'answered', askedAt: null, overall: 7 },
          { id: 2, weekOf: '2026-11-23', state: 'missed', askedAt: null, overall: null },
          { id: 1, weekOf: '2026-11-16', state: 'not_asked', askedAt: null, overall: null },
        ],
      },
    })

  it('on the portal page: open, with the photo, the scores, the items and the weeks', async () => {
    show(
      new MockCore().handle(dashboard, () => looks()),
      false,
      true,
    )
    const fold = (await screen.findByText('Appearance check')).closest('details')
    expect(fold?.open).toBe(true)
    expect(screen.getByLabelText('Appearance 7 out of 10').textContent).toBe('7/10')
    const chips = within(screen.getByRole('list', { name: 'Appearance scores' })).getAllByRole(
      'listitem',
    )
    expect(chips.map((c) => c.textContent)).toEqual([
      'Hair 6',
      'Facial hair 8',
      'Skin 7',
      'Clothes fit 5',
      'Posture 4',
    ])
    expect(screen.getByText('Synthetic item C')).toBeTruthy()
    const last = within(screen.getByRole('list', { name: 'Last time' })).getAllByRole('listitem')
    expect(last.map((l) => l.textContent)).toEqual([
      'Synthetic item A ✅ done',
      'Synthetic item B ❌ not done',
    ])
    expect(await screen.findByRole('img', { name: 'Appearance check photo' })).toBeTruthy()
    const weeks = within(screen.getByRole('list', { name: 'Appearance history' })).getAllByRole(
      'listitem',
    )
    expect(weeks.map((w) => (w.textContent ?? '').replace(/\s+/g, ' '))).toEqual([
      '2026-11-30 7/10 answered',
      '2026-11-23 -- missed',
      '2026-11-16 -- not asked',
    ])
  })

  it('on the desktop it waits in More; off, it points to the hub with no form', async () => {
    show(new MockCore().handle(dashboard, () => looks()))
    const fold = (await screen.findByText('Appearance check')).closest('details')
    expect(fold?.open).toBe(false)
    expect(fold?.parentElement?.closest('details')?.querySelector('summary')?.textContent).toBe(
      'More',
    )
    cleanup()

    show(
      new MockCore().handle(dashboard, () => data()),
      false,
      true,
    )
    expect(await screen.findByText(APPEARANCE_OFF_LINE)).toBeTruthy()
    const section = screen.getByText(APPEARANCE_OFF_LINE).closest('details')
    expect(section?.querySelector('input, textarea, select')).toBeNull()
  })
})
