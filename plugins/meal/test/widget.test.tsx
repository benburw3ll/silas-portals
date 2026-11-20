// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockActionError, MockCore } from '@silas/sdk/testing'
import { WidgetCompactContext, WidgetPageContext } from '@silas/ui'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { z } from 'zod'
import {
  ask,
  clearWeek,
  dashboard,
  DAYS,
  editPlan,
  endDay,
  importPdf,
  move,
  recent,
  split,
  toggle,
} from '../contract.ts'
import { nextMeal } from '../glance.ts'
import Widget from '../ui/index.tsx'

type Data = z.input<typeof dashboard.output>

const cells = (due: (d: string) => boolean, done: string[] = []) =>
  DAYS.map((day) => ({ day, due: due(day), done: done.includes(day) }))
const every = () => true
const item = (id: string, text: string, done: string[] = []) => ({
  id,
  text,
  optional: false,
  cells: cells(every, done),
})

/** Four meals on Wednesday: Meal 1 half done, Meal 2 and Meal 3 done, Meal 4 not started. */
function data(): Data {
  return {
    week: '2026-03-02',
    cur: 'Wed',
    date: '2026-03-04',
    streak: 2,
    split: [
      { name: 'Push', on: true },
      { name: 'Pull', on: false },
    ],
    groups: [
      {
        name: 'Meal 1',
        pins: false,
        rows: [
          item('a1', 'Zorbulon flakes (1 cup)', ['Mon']),
          item('a2', 'Quibble eggs (3)', ['Wed']),
          item('a3', 'Glimmer juice (1 glass)'),
        ],
      },
      { name: 'Meal 2', pins: false, rows: [item('b1', 'Frobnut rice (1 cup)', ['Wed'])] },
      { name: 'Meal 3', pins: false, rows: [item('c1', 'Wibble soup (1 bowl)', ['Wed'])] },
      { name: 'Meal 4', pins: false, rows: [item('d1', 'Snorkel beans (2 tbsp)')] },
      {
        name: 'Pins',
        pins: true,
        rows: [
          {
            id: 'p1',
            text: 'Vitamin Q (1 cap)',
            optional: false,
            cells: cells((d) => d === 'Mon' || d === 'Wed'),
          },
        ],
      },
    ],
    loggedDays: 1,
    editing: false,
    updatedAt: new Date().toISOString(),
  }
}

/** Three of the four meals done. */
function threeDone(): Data {
  const d = data()
  d.groups[0] = {
    name: 'Meal 1',
    pins: false,
    rows: [item('a1', 'Zorbulon flakes (1 cup)', ['Wed'])],
  }
  return d
}

/** Eight meals with long names, and the pins. */
function eight(): Data {
  const d = data()
  d.groups = [
    ...Array.from({ length: 8 }, (_, i) => ({
      name: `Meal ${String(i + 1)} with a rather long invented name for wrapping`,
      pins: false,
      rows: [item(`m${String(i)}`, `Zorbulon item number ${String(i)} and more words (123.4 g)`)],
    })),
    ...d.groups.filter((g) => g.pins),
  ]
  return d
}

function history(): z.input<typeof recent.output> {
  const days = Array.from({ length: 28 }, (_, i) => {
    const date = new Date(Date.UTC(2026, 1, 9 + i)).toISOString().slice(0, 10)
    const day = DAYS[i % 7] ?? 'Mon'
    if (date === '2026-03-02') return { date, day, state: 'perfect' as const, done: 4, due: 4 }
    if (date === '2026-03-04') return { date, day, state: 'today' as const, done: 1, due: 4 }
    return date > '2026-03-04'
      ? { date, day, state: 'future' as const, done: null, due: null }
      : { date, day, state: 'untracked' as const, done: null, due: null }
  })
  return {
    today: '2026-03-04',
    days,
    perfectDays: 1,
    bestStreak: 1,
    donePct: 100,
    missedMost: [{ item: 'Meal 2: Frobnut rice (1 cup)', missed: 2 }],
    lately: [{ date: '2026-03-02', day: 'Mon', perfect: true, done: 4, due: 4, missed: [] }],
  }
}

let client: CoreClient | undefined
/** Set by a test whose toggle should land in its own week (the page's progress test). */
let tickSaved: ((input: unknown) => void) | undefined
afterEach(() => {
  cleanup()
  client?.close()
  tickSaved = undefined
})

function show(make: () => Data = data, compact = false, page = false) {
  const mock = new MockCore()
    .handle(dashboard, () => make())
    .handle(recent, () => history())
    .handle(toggle, (input) => {
      tickSaved?.(input)
      return make()
    })
    .handle(split, () => make())
    .handle(move, () => make())
    .handle(importPdf, () => make())
    .handle(endDay, () => ({ ok: true, result: 'Ended Wed.' }))
    .handle(clearWeek, () => ({ ok: true, result: 'Cleared.' }))
    .handle(editPlan, () => ({ ok: true, result: 'Swapped flakes for toast.' }))
    .handle(ask, () => ({ ok: true, answer: 'You skip the rice.' }))
  client = mock.client({ plugin: 'meal' })
  const widget = (
    <CoreProvider client={client}>
      {page ? (
        <WidgetPageContext.Provider value={{ page: true, popIn: () => undefined }}>
          <Widget />
        </WidgetPageContext.Provider>
      ) : (
        <Widget />
      )}
    </CoreProvider>
  )
  render(
    compact ? (
      <WidgetCompactContext.Provider
        value={{ setting: 'on', defaultOn: true, expanded: false, reducedMotion: true }}
      >
        {widget}
      </WidgetCompactContext.Provider>
    ) : (
      widget
    ),
  )
  return mock
}

const inputs = (mock: MockCore, action: string) =>
  mock.calls.filter((c) => c.action === action).map((c) => c.input)

const fold = (name: string) => {
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${name}`) }))
}

/** Text that the number face's spans split (#751): the innermost element that reads all of it. */
const reads = (text: string) => (_: string, el: Element | null) =>
  el !== null && el.textContent === text && ![...el.children].some((c) => c.textContent === text)
/** The numbers set in `Num` under an element. */
const nums = (el: Element) => [...el.querySelectorAll('[class*="_num_"]')].map((n) => n.textContent)

describe('the meal widget', () => {
  it('shows a row per meal, the Supplements row and the day’s bar', async () => {
    show()
    // The first render waits for the widget's reads: on a busy CI runner that can pass 1 s.
    expect(await screen.findByRole('region', { name: 'Meal 4' }, { timeout: 5000 })).toBeTruthy()
    for (const [meal, count] of [
      ['Meal 1', '1 of 3'],
      ['Meal 2', '1 of 1'],
      ['Meal 3', '1 of 1'],
      ['Meal 4', '0 of 1'],
      ['Supplements', '0 of 1'],
    ] as const) {
      expect(
        within(screen.getByRole('region', { name: meal })).getByText(reads(count)),
      ).toBeTruthy()
    }
    // The numbers in the body's own text are in the number face (#751); the words are not.
    expect(
      nums(within(screen.getByRole('region', { name: 'Meal 1' })).getByText(reads('1 of 3'))),
    ).toEqual(['1', '3'])
    // The scene's next-check view (#388) names the first meal the widget lists with items left,
    // with the count its row shows.
    const next = nextMeal(dashboard.output.parse(data()))
    expect(next).toEqual({ title: 'Meal 1', at: null, state: '1 of 3' })
    expect(
      within(screen.getByRole('region', { name: next.title })).getByText(reads(next.state)),
    ).toBeTruthy()
    // Two meals done of four; the bar fills with the items: 3 of 7 due is 43%.
    expect(screen.getByRole('meter', { name: '2 of 4 meals' }).getAttribute('aria-valuenow')).toBe(
      '43',
    )
    expect(nums(screen.getByText(reads('2 of 4 meals')))).toEqual(['2', '4'])
    expect(screen.getByText('43%')).toBeTruthy()
    // The status line is the day in progress; the streak is a chip.
    expect(screen.getByText('Wednesday')).toBeTruthy()
    expect(nums(screen.getByText(reads('2 days')))).toEqual(['2'])
    // The rest is folded away.
    expect(screen.queryByRole('group', { name: 'This week' })).toBeNull()
    expect(screen.queryByLabelText('Change the plan or ask')).toBeNull()
  })

  it('ticks every open item of a meal from its circle, and unticks a finished one', async () => {
    const mock = show()
    const ticks = (n: number) =>
      waitFor(() => {
        expect(inputs(mock, 'meal.toggle')).toHaveLength(n)
      })
    // One cell at a time: Meal 1's two open items go one after the other.
    fireEvent.click(await screen.findByRole('button', { name: 'Tick all of Meal 1 on Wed' }))
    await ticks(2)
    fireEvent.click(screen.getByRole('button', { name: 'Untick all of Meal 2 on Wed' }))
    await ticks(3)
    fireEvent.click(screen.getByRole('button', { name: 'Tick all of Supplements on Wed' }))
    await waitFor(() => {
      expect(inputs(mock, 'meal.toggle')).toEqual([
        { day: 'Wed', id: 'a1', done: true },
        { day: 'Wed', id: 'a3', done: true },
        { day: 'Wed', id: 'b1', done: false },
        { day: 'Wed', id: 'p1', done: true },
      ])
    })
  })

  it('opens one meal’s items at a time, and ticks one item', async () => {
    const mock = show()
    fireEvent.click(await screen.findByRole('button', { name: /^Meal 1/ }))
    expect(screen.getByText('Zorbulon flakes')).toBeTruthy()
    expect(screen.getByText('1 cup')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^Meal 2/ }))
    expect(screen.queryByText('Zorbulon flakes')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Frobnut rice (1 cup) on Wed' }))
    await waitFor(() => {
      expect(inputs(mock, 'meal.toggle')).toEqual([{ day: 'Wed', id: 'b1', done: false }])
    })
  })

  it('moves a food when it’s dropped on another meal', async () => {
    const mock = show()
    fireEvent.click(await screen.findByRole('button', { name: /^Meal 2/ }))
    const store = new Map<string, string>()
    const dataTransfer = {
      setData: (k: string, v: string) => store.set(k, v),
      getData: (k: string) => store.get(k) ?? '',
    }
    fireEvent.dragStart(screen.getByText('Frobnut rice'), { dataTransfer })
    fireEvent.drop(screen.getByRole('region', { name: 'Meal 1' }), { dataTransfer })
    await waitFor(() => {
      expect(inputs(mock, 'meal.move')).toEqual([{ id: 'b1', to: 'Meal 1' }])
    })
  })

  it('renders the compact line: the meals done, the day and the streak', async () => {
    show(threeDone, true)
    expect(await screen.findByText('3 of 4')).toBeTruthy()
    expect(screen.getByText('Wednesday · 2 days')).toBeTruthy()
    // Folded: no rows under the line.
    expect(screen.queryByRole('region', { name: 'Meal 1' })).toBeNull()
  })

  it('says "--" and "No data yet" on the compact line for an empty plan', async () => {
    show(() => ({ ...data(), groups: [] }), true)
    expect(await screen.findByText('No data yet')).toBeTruthy()
    expect(screen.getByText('--')).toBeTruthy()
  })

  it('says everything checked when the day is complete', async () => {
    show(() => {
      const d = threeDone()
      d.groups = d.groups.filter((g) => g.name !== 'Meal 4' && !g.pins)
      return d
    })
    expect(await screen.findByText('Wednesday · everything checked')).toBeTruthy()
  })

  it('sets no width over 340 px and clips no unwrapped text, eight meals and every fold', async () => {
    show(eight)
    expect(await screen.findAllByRole('region', { name: /^Meal \d/ })).toHaveLength(8)
    fireEvent.click(screen.getByRole('button', { name: /^Meal 8/ }))
    expect(screen.getByRole('region', { name: 'Supplements' })).toBeTruthy()
    // jsdom has no layout, so the check is on the styles: nothing sets a width or min-width over
    // 340 px, and text kept on one line ellipsizes. Measured in a browser for the PR as well.
    const fits = () => {
      for (const el of document.querySelectorAll<HTMLElement>('[style]')) {
        for (const prop of ['width', 'minWidth'] as const) {
          const px = /^(\d+)px$/.exec(el.style[prop])
          if (px?.[1] !== undefined) expect(Number(px[1])).toBeLessThanOrEqual(340)
        }
        expect(el.style.whiteSpace === 'nowrap' && el.style.overflow !== 'hidden').toBe(false)
      }
    }
    fits()
    fold('This week')
    expect(await screen.findByLabelText('Lately')).toBeTruthy()
    fits()
    fold('Ask or change the plan')
    fits()
    fold('More')
    fits()
  })

  it('leaves optional items out of a meal’s count, as the bar and the streak do', async () => {
    show(() => {
      const d = threeDone()
      d.groups = d.groups.filter((g) => g.name !== 'Meal 4' && !g.pins)
      const first = d.groups[0]
      if (first !== undefined) {
        first.rows.push({ ...item('a9', 'Extra wobble (1)'), optional: true })
      }
      return d
    })
    expect(await screen.findByText('Wednesday · everything checked')).toBeTruthy()
    expect(
      within(screen.getByRole('region', { name: 'Meal 1' })).getByText(reads('1 of 1')),
    ).toBeTruthy()
    expect(screen.getByRole('meter', { name: '3 of 3 meals' })).toBeTruthy()
  })

  it('says so when a tick from a meal’s circle fails, and stops there', async () => {
    let calls = 0
    const mock = new MockCore()
      .handle(dashboard, () => data())
      .handle(toggle, () => {
        calls++
        throw new MockActionError('refused', 'Zorbulon refused the tick')
      })
    client = mock.client({ plugin: 'meal' })
    render(
      <CoreProvider client={client}>
        <Widget />
      </CoreProvider>,
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Tick all of Meal 1 on Wed' }))
    expect(await screen.findByText(/Zorbulon refused the tick/)).toBeTruthy()
    expect(calls).toBe(1)
  })

  it('has no colour values in its source, only the family’s tokens', () => {
    const src = readFileSync(join(import.meta.dirname, '..', 'ui', 'index.tsx'), 'utf8')
    // A colour sits in a string ('#fff', 'rgb(...)', '1px solid #fff'); "(#358)" in a comment
    // is an issue.
    expect(src).not.toMatch(/rgba?\(|hsla?\(|['"`\s]#[0-9a-f]{3,8}\b/i)
  })

  it('folds the week strip, the split and History under This week', async () => {
    const mock = show()
    await screen.findByRole('region', { name: 'Meal 1' })
    fold('This week')
    expect(screen.getByRole('button', { name: 'Wed: 3 of 7' }).getAttribute('aria-pressed')).toBe(
      'true',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Pull' }))
    fireEvent.click(screen.getByRole('button', { name: 'Mon: 1 of 7' }))
    expect(screen.getByRole('meter', { name: '0 of 4 meals on Mon' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Tick all of Meal 4 on Mon' }))
    expect(await screen.findByRole('img', { name: '2026-03-02: perfect, 4 of 4' })).toBeTruthy()
    expect(screen.getByText('Meal 2: Frobnut rice (1 cup)')).toBeTruthy()
    await waitFor(() => {
      expect(inputs(mock, 'meal.split')).toEqual([{ name: 'Pull', reset: false }])
      expect(inputs(mock, 'meal.toggle')).toEqual([{ day: 'Mon', id: 'd1', done: true }])
    })
  })

  it('changes the plan or asks from the folded box', async () => {
    const mock = show()
    await screen.findByRole('region', { name: 'Meal 1' })
    fold('Ask or change the plan')
    const box = screen.getByLabelText('Change the plan or ask')
    fireEvent.change(box, { target: { value: 'toast instead of flakes' } })
    fireEvent.click(screen.getByRole('button', { name: 'Change' }))
    expect(await screen.findByText('Swapped flakes for toast.')).toBeTruthy()
    fireEvent.change(box, { target: { value: 'what do I miss?' } })
    fireEvent.submit(box)
    expect(await screen.findByText('You skip the rice.')).toBeTruthy()
    expect(inputs(mock, 'meal.edit_plan')).toEqual([{ change: 'toast instead of flakes' }])
    expect(inputs(mock, 'meal.ask')).toEqual([{ question: 'what do I miss?' }])
  })

  it('ends the day under More, and clears the week only on a second tap', async () => {
    const mock = show()
    await screen.findByRole('region', { name: 'Meal 1' })
    fold('More')
    fireEvent.click(screen.getByRole('button', { name: 'End Wed' }))
    fireEvent.click(screen.getByRole('button', { name: 'Clear this week' }))
    expect(inputs(mock, 'meal.clear_week')).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Tap again to clear' }))
    await waitFor(() => {
      expect(inputs(mock, 'meal.end_day')).toEqual([{}])
      expect(inputs(mock, 'meal.clear_week')).toEqual([{}])
    })
  })

  it('sends a picked PDF to the import', async () => {
    const mock = show()
    await screen.findByRole('region', { name: 'Meal 1' })
    fold('More')
    const file = new File(['%PDF-1.7 synthetic'], 'plan.pdf', { type: 'application/pdf' })
    fireEvent.change(screen.getByLabelText('Plan PDF'), { target: { files: [file] } })
    expect(await screen.findByText('New plan loaded ✓')).toBeTruthy()
    expect(inputs(mock, 'meal.import_pdf')).toEqual([{ pdf: btoa('%PDF-1.7 synthetic') }])
  })
})

/** An invented week for the page: one meal of two items, nothing ticked yet. */
function example(): Data {
  const d = data()
  d.groups = [
    {
      name: 'Example meal',
      pins: false,
      rows: [item('e1', 'Item A (1 cup)'), item('e2', 'Item B (2 tbsp)')],
    },
  ]
  return d
}

describe('the meal widget on the portal’s page (#470)', () => {
  // jsdom lays nothing out: this checks the two columns' rule and contents; the layout itself is
  // measured in a browser for the PR.
  it('shows the day’s checklist and the plan in two columns, every meal open', async () => {
    show(example, false, true)
    expect(await screen.findByText('Item A')).toBeTruthy()
    // Both columns' headings, the rows with no fold opened, and the frame at the page's width.
    expect(screen.getByRole('heading', { name: 'Checklist · Wednesday' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Ask or change the plan' })).toBeTruthy()
    expect(screen.getByLabelText('Change the plan or ask')).toBeTruthy()
    expect(screen.getByText('Item B')).toBeTruthy()
    expect(screen.getByText('2 tbsp')).toBeTruthy()
    expect(document.querySelector('[data-wb-page="wide"]')).not.toBeNull()
    const grid = screen.getByTestId('meal-page')
    expect(grid.className).toBe('meal-page')
    expect(grid.textContent).toContain('minmax(0, 5fr) minmax(0, 7fr)')
    // No fold lines on the page: each section is open under its heading.
    expect(screen.queryByRole('button', { name: /^This week/ })).toBeNull()
    expect(screen.queryByRole('button', { expanded: false, name: /^More/ })).toBeNull()
  })

  it('ticks an item through the same action as the ring, and the progress follows', async () => {
    let week = example()
    tickSaved = (input) => {
      const { day, id, done } = input as { day: string; id: string; done: boolean }
      week = structuredClone(week)
      for (const g of week.groups) {
        for (const r of g.rows) {
          if (r.id !== id) continue
          for (const c of r.cells) if (c.day === day) c.done = done
        }
      }
    }
    const mock = show(() => week, false, true)
    expect(
      (await screen.findByRole('meter', { name: '0 of 1 meals' })).getAttribute('aria-valuenow'),
    ).toBe('0')
    fireEvent.click(screen.getByRole('button', { name: 'Item A (1 cup) on Wed' }))
    await waitFor(() => {
      expect(
        screen.getByRole('meter', { name: '0 of 1 meals' }).getAttribute('aria-valuenow'),
      ).toBe('50')
    })
    expect(inputs(mock, 'meal.toggle')).toEqual([{ day: 'Wed', id: 'e1', done: true }])
    expect(
      within(screen.getByRole('region', { name: 'Example meal' })).getByText(reads('1 of 2')),
    ).toBeTruthy()
  })

  it('has every control of the ring body on the page', async () => {
    // The ring body's controls by their accessible names: the rows (Meal 1 open), then each fold's
    // (the ring opens one fold at a time). Buttons by name; the two fields by their labels.
    const ring: [string | null, (string | RegExp)[], string[]][] = [
      [null, ['Tick all of Meal 1 on Wed', /^Meal 1/, 'Zorbulon flakes (1 cup) on Wed'], []],
      ['This week', ['Wed: 3 of 7', 'Push', 'Pull', 'Reset the split'], []],
      ['Ask or change the plan', [], ['Change the plan or ask']],
      ['More', ['End Wed', 'New plan PDF', 'Clear this week'], ['Plan PDF']],
    ]
    const present = (buttons: (string | RegExp)[], fields: string[]) => {
      for (const name of buttons) expect(screen.getByRole('button', { name })).toBeTruthy()
      for (const name of fields) expect(screen.getByLabelText(name)).toBeTruthy()
    }
    show()
    fireEvent.click(await screen.findByRole('button', { name: /^Meal 1/ }))
    for (const [f, buttons, fields] of ring) {
      if (f !== null) fold(f)
      present(buttons, fields)
    }
    cleanup()

    // The page: all of them at once, with nothing to open first.
    show(data, false, true)
    await screen.findByLabelText('Lately')
    for (const [, buttons, fields] of ring) present(buttons, fields)
    // The ones that appear on use: Ask and Change once there is text, Back to today off today.
    fireEvent.change(screen.getByLabelText('Change the plan or ask'), { target: { value: 'x' } })
    expect(screen.getByRole('button', { name: 'Ask' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Change' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Mon: 1 of 7' }))
    expect(screen.getByRole('button', { name: 'Back to today' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Checklist · Monday' })).toBeTruthy()
  })
})
