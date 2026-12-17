// @vitest-environment jsdom
// The Physique widget against a mock core, with synthetic data and a 1-pixel image.
import { cleanup, render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { WidgetPageContext } from '@silas/ui'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import {
  addCheckin,
  beforeAfter,
  CATEGORIES,
  Checkin,
  dashboard,
  judge,
  photo,
  setPhotoSide,
  Dashboard,
} from '../contract.ts'
import Widget, {
  APPEARANCE_OFF_LINE,
  checkinAge,
  compactLine,
  focusFor,
  historyTitle,
  scoreTone,
  todayIn,
} from '../ui/index.tsx'

let client: CoreClient | undefined
// A fake clock two days after the last check-in (Sun, Mar 1), so it reads by its weekday (#1442).
const TODAY = new Date('2026-03-03T12:00:00.000Z')
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(TODAY)
})
afterEach(() => {
  cleanup()
  client?.close()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const ID = 'a'.repeat(64)
const pic = (name: string) => ({ name, original: ID, view: null, thumb: null })

/** A tiny synthetic image file for the add card. */
const photoFile = (name: string) =>
  new File([new Uint8Array([1, 2, 3])], name, { type: 'image/jpeg' })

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
        judgedAt: '2026-02-20T08:00:00.000+01:00',
        model: 'claude-sonnet-5-5',
      },
      {
        index: 1,
        date: '2026-03-01',
        weight: 181.4,
        // The Weight portal's weigh-in of the day before: none on the photos' day.
        weighIn: { date: '2026-02-28', weight: 181.4 },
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
        addedAt: '2026-03-02T09:00:00.000+01:00',
        photo: pic('i1.png'),
      },
    ],
    compare: true,
    prompt: 'A synthetic prompt.',
    defaultPrompt: 'The default prompt.',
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

function show(mock: MockCore, page = false) {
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
    ) : (
      widget
    ),
  )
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
    // Under the photos: their day and the weight on it, from the day before when that day had none.
    expect(screen.getByText('Sun 3/1 · 181.4 lb (weighed Sat 2/28)')).toBeTruthy()
    // No weight chart or trend anywhere in the body: the Weight portal has them.
    expect(screen.queryByText(/Weight trend/)).toBeNull()
    // The rest waits under one More fold, closed by default.
    const more = screen.getByText('More').closest('details')
    expect(more?.open).toBe(false)
    expect(more?.textContent).toContain('Top 3 focus')
  })

  it('a judged check-in with three photos: three tiles, the day under them, the Overall big and a toned chip per part', async () => {
    show(new MockCore().handle(dashboard, () => judged()))
    await screen.findByText('Check-in #14 · Sunday')
    const tiles = within(await screen.findByRole('group', { name: 'Photos' }))
    // Only the first three in the body; the fourth waits under More's "More photos".
    expect((await tiles.findAllByRole('img')).map((i) => i.getAttribute('alt'))).toEqual([
      'Pose A.jpg',
      'Pose B.jpg',
      'Pose C.jpg',
    ])
    // No file names under the tiles: one line with the day, and no weight when none is known.
    expect(tiles.queryByText('Pose A.jpg')).toBeNull()
    expect(screen.getByText(/^Sun \d+\/\d+$/)).toBeTruthy()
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
    // Each chip's score is in the number face (#751); its part's name is not.
    expect(chips.map((c) => c.querySelector('[class*="_num_"]')?.textContent)).toEqual([
      '8.2',
      '6.4',
      '5.1',
      '4.3',
      '7.0',
    ])
    // A click enlarges a tile in place.
    await userEvent.click(tiles.getByRole('img', { name: 'Pose B.jpg' }))
    expect(screen.getByRole('dialog', { name: 'Pose B.jpg' })).toBeTruthy()
  })

  it('says when the advice was judged on the owner’s clock', async () => {
    const mock = new MockCore().handle(dashboard, () => judged())
    mock.owner = { ...mock.owner, timeZone: 'Asia/Tokyo' }
    show(mock)
    const when = new Date('2026-02-20T08:00:00.000+01:00').toLocaleString(undefined, {
      timeZone: 'Asia/Tokyo',
    })
    await screen.findByText(`Advice  (${when})`, { normalizer: (s) => s })
  })

  it('a check-in without photos says so in its day line, with no empty tile', async () => {
    const d = judged()
    show(
      new MockCore().handle(dashboard, () => ({
        ...d,
        checkins: d.checkins.map((c) => ({ ...c, photos: [] })),
      })),
    )
    expect(await screen.findByText(/^Sun \d+\/\d+ · no photos$/)).toBeTruthy()
    expect(screen.queryByRole('group', { name: 'Photos' })).toBeNull()
    expect(screen.queryAllByRole('img')).toHaveLength(0)
  })

  it('before the first check-in: one line, Add check-in as the primary, no Judge me (#842)', async () => {
    show(new MockCore().handle(dashboard, () => data({ checkins: [], inspiration: [] })))
    const line = await screen.findByText(
      'Add a check-in: a few photos. Your weight comes from the Weight portal by itself.',
    )
    // At the body's small text, as every other line (#1496).
    expect(line.style.fontSize).toBe('12px')
    expect(screen.queryByText('No photos')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Judge me' })).toBeNull()
    // No inspiration saved: no Compare switch either (#906).
    expect(screen.queryByRole('switch', { name: 'Compare to inspiration' })).toBeNull()
    const add = screen.getByRole('button', { name: '+ Add check-in' })
    const inspo = screen.getByRole('button', { name: '+ Add inspiration' })
    // The primary look is Button's extra class: Add check-in has it, Add inspiration doesn't.
    expect(add.className).not.toBe(inspo.className)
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

  it('judges at once on Judge me, with no consent step (#756)', async () => {
    const calls: string[] = []
    const mock = new MockCore()
      .handle(dashboard, () => data())
      .handle(judge, (input) => {
        calls.push(`judge:${String(input.index)}`)
        return { model: 'claude-sonnet-5-5', refsUsed: 1, refNote: null, usd: 0.04 }
      })
    show(mock)
    await userEvent.click(await screen.findByRole('button', { name: 'Judge me' }))
    await screen.findByText('Judged by claude-sonnet-5-5 vs 1 inspiration photo.')
    expect(calls).toEqual(['judge:1'])
    expect(screen.queryByText('Send photos to Claude?')).toBeNull()
  })

  it('names each check-in photo’s view under its tile, and saves the owner’s own pick', async () => {
    const base = data()
    const picked: unknown[] = []
    const mock = new MockCore()
      .handle(dashboard, () => ({
        ...base,
        checkins: base.checkins.map((c) =>
          c.index === 1
            ? {
                ...c,
                photos: [
                  { ...pic('20260301-070000-2.jpg'), side: 'front' as const },
                  pic('20260301-070000-1.jpg'),
                ],
              }
            : c,
        ),
      }))
      .handle(setPhotoSide, (input) => {
        picked.push(input)
        return { saved: true }
      })
    show(mock)
    const front = await screen.findByRole<HTMLSelectElement>('combobox', {
      name: 'View of photo 1',
    })
    expect(front.value).toBe('front')
    // A photo not looked at yet says so, and takes a label like any other.
    const waiting = screen.getByRole<HTMLSelectElement>('combobox', { name: 'View of photo 2' })
    expect(waiting.selectedOptions[0]?.textContent).toBe('No label yet')
    await userEvent.selectOptions(waiting, 'Back')
    expect(picked).toEqual([{ name: '20260301-070000-1.jpg', side: 'back' }])
  })

  it('adds a check-in with photos and no weight field, and says what is missing first', async () => {
    const added: unknown[] = []
    const mock = new MockCore()
      .handle(dashboard, () => data())
      .handle(addCheckin, (input) => {
        added.push(input)
        return { index: 2, photos: 0, kind: 'checkin' as const }
      })
    show(mock)
    await userEvent.click(await screen.findByRole('button', { name: '+ Add check-in' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save check-in' }))
    expect(screen.getByRole('alert').textContent).toBe('Add at least one photo.')
    // The weight is the Weight portal's: the card has no field for it.
    expect(screen.queryByLabelText(/Weight/)).toBeNull()
    await userEvent.upload(screen.getByLabelText('Choose photos'), photoFile('front.jpg'))
    await userEvent.click(screen.getByRole('button', { name: 'Save check-in' }))
    await screen.findByText('Check-in saved.')
    expect(added).toMatchObject([
      { note: '', photos: [{ fileName: 'front.jpg' }], kind: 'checkin' },
    ])
    expect(added[0]).not.toHaveProperty('weight')
  })

  it('marks each entry Check-in or Candid, and saves the kind the add card shows (#682)', async () => {
    const added: unknown[] = []
    const base = data()
    const [first, second] = base.checkins
    if (first === undefined || second === undefined) throw new Error('the fixture has two')
    const mock = new MockCore()
      .handle(dashboard, () => ({
        ...base,
        // The first has no kind, as an entry saved before kinds: it reads as a check-in.
        checkins: [first, { ...second, kind: 'candid' as const }],
        todayKind: 'candid' as const,
      }))
      .handle(addCheckin, (input) => {
        added.push(input)
        return { index: 2, photos: 0, kind: input.kind ?? 'checkin' }
      })
    show(mock)
    await screen.findByText('Candid #2 · Sunday · scores pending')
    const marks = [...document.querySelectorAll('[data-kind]')].map((b) => b.textContent)
    expect(marks[0]).toMatch(/^Candid · /)
    expect(marks[1]).toMatch(/^Check-in · /)
    // The add card starts on the day's kind, and the owner can switch it before saving.
    await userEvent.click(screen.getByRole('button', { name: '+ Add check-in' }))
    const saveAs = screen.getByRole('group', { name: 'Save as' })
    expect(
      within(saveAs).getByRole('button', { name: 'Candid' }).getAttribute('aria-pressed'),
    ).toBe('true')
    await userEvent.upload(screen.getByLabelText('Choose photos'), photoFile('candid.jpg'))
    await userEvent.click(screen.getByRole('button', { name: 'Save candid photo' }))
    await screen.findByText('Candid photo saved.')
    await userEvent.click(screen.getByRole('button', { name: '+ Add check-in' }))
    await userEvent.click(
      within(screen.getByRole('group', { name: 'Save as' })).getByRole('button', {
        name: 'Check-in',
      }),
    )
    await userEvent.upload(screen.getByLabelText('Choose photos'), photoFile('front.jpg'))
    await userEvent.click(screen.getByRole('button', { name: 'Save check-in' }))
    await screen.findByText('Check-in saved.')
    expect(added).toMatchObject([{ kind: 'candid' }, { kind: 'checkin' }])
  })
})

describe('helpers', () => {
  it('counts the history by kind: check-ins, then candid entries when there are any (#1108)', () => {
    const [first] = data().checkins
    if (first === undefined) throw new Error('the fixture has a check-in')
    const entry = (kind: 'checkin' | 'candid') => Checkin.parse({ ...first, kind })
    expect(historyTitle([entry('checkin'), entry('checkin'), entry('candid')])).toBe(
      'History  (2 check-ins · 1 candid)',
    )
    expect(historyTitle([entry('checkin'), entry('checkin')])).toBe('History  (2 check-ins)')
  })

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
        learned: ['Synthetic look line one', 'Synthetic look line two'],
        latest: {
          id: 3,
          weekOf: '2026-11-30',
          state: 'answered',
          askedAt: '2026-12-03T15:00:00.000Z',
          answeredAt: '2026-12-03T15:01:00.000Z',
          photo: pic('20261203-160100.jpg'),
          // A check judged while posture was scored: its chip is gone.
          scores: { hair: 6, facial_hair: 8, skin: 7, clothes_fit: 5, posture: 4, overall: 7 },
          notes: ['A synthetic note.'],
          doNext: ['Synthetic item C'],
          previous: [
            { item: 'Synthetic item A', state: 'done', remark: 'Synthetic remark on A' },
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
      true,
    )
    // The fold's title carries the newest judged week, so a closed fold still shows it.
    const fold = (await screen.findByText('Appearance check (7/10 · week of Mon 11/30)')).closest(
      'details',
    )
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
    ])
    expect(screen.getByText('Synthetic item C')).toBeTruthy()
    const last = within(screen.getByRole('list', { name: 'Last time' })).getAllByRole('listitem')
    expect(last.map((l) => l.textContent)).toEqual([
      'Synthetic item A ✅ done · Synthetic remark on A',
      'Synthetic item B ❌ not done',
    ])
    const look = within(screen.getByRole('list', { name: 'Your look so far' })).getAllByRole(
      'listitem',
    )
    expect(look.map((l) => l.textContent)).toEqual([
      'Synthetic look line one',
      'Synthetic look line two',
    ])
    expect(await screen.findByRole('img', { name: 'Appearance check photo' })).toBeTruthy()
    const weeks = within(screen.getByRole('list', { name: 'Appearance history' })).getAllByRole(
      'listitem',
    )
    // The earlier weeks only, in words: the newest is the card above.
    expect(weeks.map((w) => w.textContent)).toEqual([
      'Week of Mon 11/23 · missed',
      'Week of Mon 11/16 · not asked',
    ])
  })

  it('on the desktop it is its own closed fold with the score in its title; off, it points to the hub with no form', async () => {
    show(new MockCore().handle(dashboard, () => looks()))
    const fold = (await screen.findByText('Appearance check (7/10 · week of Mon 11/30)')).closest(
      'details',
    )
    expect(fold?.open).toBe(false)
    // Not inside More: the small body shows the score without opening anything.
    expect(fold?.parentElement?.closest('details')).toBeNull()
    cleanup()

    show(
      new MockCore().handle(dashboard, () => data()),
      true,
    )
    expect(await screen.findByText(APPEARANCE_OFF_LINE)).toBeTruthy()
    const section = screen.getByText(APPEARANCE_OFF_LINE).closest('details')
    expect(section?.querySelector('input, textarea, select')).toBeNull()
  })
})

/** A ResizeObserver that reports every box it watches `width` px wide. */
function boxesAt(width: number) {
  return class {
    readonly #report: ResizeObserverCallback
    constructor(report: ResizeObserverCallback) {
      this.#report = report
    }
    observe(target: Element) {
      const entry = { target, contentRect: { width } } as unknown as ResizeObserverEntry
      this.#report([entry], this)
    }
    unobserve() {
      return undefined
    }
    disconnect() {
      return undefined
    }
  }
}

describe('the body on the portal’s page (#1075)', () => {
  it('at 700 px it lays out in two columns, Progress beside the history', async () => {
    vi.stubGlobal('ResizeObserver', boxesAt(700))
    show(
      new MockCore().handle(dashboard, () => data()),
      true,
    )
    await screen.findByText('Check-in #2 · Sunday · scores pending')
    const wide = document.querySelector('[data-layout="wide"]')
    expect(wide).not.toBeNull()
    const left = wide?.querySelector('[data-column="check-in"]')
    const right = wide?.querySelector('[data-column="progress"]')
    // The check-in, its buttons and its history on the left, open and out of More.
    expect(left?.querySelector('[role="group"][aria-label="Photos"]')).not.toBeNull()
    expect(left?.textContent).toContain('Judge me')
    const history = screen.getByText('History  (2 check-ins)', { normalizer: (s) => s })
    const fold = history.closest('details')
    expect(fold?.open).toBe(true)
    expect(left?.contains(fold ?? null)).toBe(true)
    expect(fold?.parentElement?.closest('details')).toBeNull()
    // Progress, open, in the other column.
    const progress = screen.getByText('Progress').closest('details')
    expect(progress?.open).toBe(true)
    expect(right?.contains(progress ?? null)).toBe(true)
    expect(left?.contains(progress ?? null)).toBe(false)
  })

  it('at 400 px it is one column, as today, with the history under More', async () => {
    vi.stubGlobal('ResizeObserver', boxesAt(400))
    show(
      new MockCore().handle(dashboard, () => data()),
      true,
    )
    await screen.findByText('Check-in #2 · Sunday · scores pending')
    expect(document.querySelector('[data-layout="wide"]')).toBeNull()
    const history = screen.getByText('History  (2 check-ins)', { normalizer: (s) => s })
    expect(
      history.closest('details')?.parentElement?.closest('details')?.querySelector('summary')
        ?.textContent,
    ).toBe('More')
    expect(screen.getByText('Progress').closest('details')?.open).toBe(true)
  })

  it('the frame is wide only on the portal’s page; the console’s pane stays narrow at any width', async () => {
    vi.stubGlobal('ResizeObserver', boxesAt(700))
    show(
      new MockCore().handle(dashboard, () => data()),
      true,
    )
    await screen.findByText('Check-in #2 · Sunday · scores pending')
    expect(document.querySelector('[data-wb-page]')?.getAttribute('data-wb-page')).toBe('wide')
    cleanup()
    client?.close()

    show(new MockCore().handle(dashboard, () => data()))
    await screen.findByText('Check-in #2 · Sunday · scores pending')
    expect(document.querySelector('[data-wb-family]')?.hasAttribute('data-wb-page')).toBe(false)
    expect(document.querySelector('[data-layout="wide"]')).toBeNull()
  })
})

describe('before and after', () => {
  it('shows the stitched picture under the photos, with its days, and steps through the photos', async () => {
    const asked: unknown[] = []
    const mock = new MockCore().handle(dashboard, () => data())
    mock.handle(beforeAfter, (input) => {
      asked.push(input)
      return {
        ok: true as const,
        found: true,
        reason: null,
        before: { index: 0, date: '2026-02-01' },
        after: { index: 1, date: '2026-03-01' },
        days: 28,
        places: 2,
        chatPhotos: [{ type: 'image/jpeg' as const, data: PIXEL }],
      }
    })
    show(mock)
    const picture = await screen.findByRole('img', {
      name: 'Before and after: Sun 2/1 → Sun 3/1 · 4 weeks apart',
    })
    expect(picture.closest('details')?.open).toBe(true)
    expect(screen.getByText('Before and after (4 weeks)')).toBeTruthy()
    expect(asked[0]).toEqual({ index: 1, photo: 1 })
    await userEvent.click(screen.getByRole('button', { name: 'Photo 1 of 2 · next' }))
    await screen.findByRole('button', { name: 'Photo 2 of 2 · next' })
    expect(asked.at(-1)).toEqual({ index: 1, photo: 2 })
  })

  it('goes back to the first picture when the step shown is gone, as after a changed label', async () => {
    const asked: number[] = []
    const mock = new MockCore().handle(dashboard, () => data())
    mock.handle(beforeAfter, ({ photo = 1 }) => {
      asked.push(photo)
      const sides = {
        before: { index: 0, date: '2026-02-01' },
        after: { index: 1, date: '2026-03-01' },
      }
      return photo === 1
        ? {
            ok: true as const,
            found: true,
            reason: null,
            ...sides,
            days: 28,
            places: 2,
            chatPhotos: [{ type: 'image/jpeg' as const, data: PIXEL }],
          }
        : {
            ok: true as const,
            found: false,
            reason: 'unreadable' as const,
            ...sides,
            days: null,
            places: 0,
            chatPhotos: null,
          }
    })
    show(mock)
    await userEvent.click(await screen.findByRole('button', { name: 'Photo 1 of 2 · next' }))
    await vi.waitFor(() => {
      expect(asked).toContain(2)
    })
    // Once the answer for step 2 is in, the fold is still there, on its first picture.
    await new Promise((resolve) => setTimeout(resolve, 30))
    await screen.findByRole('button', { name: 'Photo 1 of 2 · next' })
  })

  it('says one line when no check-in is that far back', async () => {
    const mock = new MockCore().handle(dashboard, () => data())
    mock.handle(beforeAfter, () => ({
      ok: true as const,
      found: false,
      reason: 'no-earlier' as const,
      before: null,
      after: { index: 1, date: '2026-03-01' },
      days: null,
      places: 0,
      chatPhotos: null,
    }))
    show(mock)
    await screen.findByText('Before and after: comes with a check-in from about 4 weeks before.')
  })
})

describe('how old a check-in is (#1442)', () => {
  it('keeps the weekday within six days, and says its age past that', () => {
    const today = todayIn('UTC')
    expect(today).toBe('2026-03-03')
    // Three days old keeps its weekday; five weeks old says so, in the line and the compact line.
    expect(checkinAge('2026-02-28', today)).toBe('Saturday')
    expect(checkinAge('2026-02-23', today)).toBe('8 days ago')
    expect(checkinAge('2026-01-27', today)).toBe('5 weeks ago')
    const old = judged()
    const [last] = old.checkins
    if (last === undefined) throw new Error('the fixture has a check-in')
    const line = compactLine(
      Dashboard.parse({ ...old, checkins: [{ ...last, date: '2026-01-27' }] }),
      false,
      false,
      today,
    )
    // The age changes the words only: the tone is still the score's.
    expect(line).toEqual({
      value: '7.8',
      state: 'Check-in #14 · 5 weeks ago',
      tone: scoreTone(7.8),
    })
  })
})
