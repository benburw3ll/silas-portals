// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockActionError, MockCore } from '@silas/sdk/testing'
import { COMPACT_STATE_TEXT, SlotCardContext, WidgetPageContext } from '@silas/ui'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import {
  addExtra,
  ask,
  changePlan,
  clearWeek,
  dashboard,
  estimateExtras,
  day,
  DAYS,
  editPlan,
  endDay,
  undoEndDay,
  failDay,
  failDaysRead,
  importPdf,
  move,
  recent,
  markCheat,
  removeExtra,
  split,
  tick,
  toggle,
  train,
} from '../contract.ts'
import { nextFood } from '../glance.ts'
import { musclesOf } from '../muscles.ts'
import { BodyPair } from '../ui/figure.tsx'
import Widget, { cards, compactLine, FailTile } from '../ui/index.tsx'

type Data = z.input<typeof dashboard.output>

const cells = (due: (d: string) => boolean, done: string[] = []) =>
  DAYS.map((day) => ({ day, due: due(day), done: done.includes(day) }))
const every = () => true
const food = (id: string, text: string, folder: string | null, done: string[] = []) => ({
  id,
  text,
  folder,
  optional: false,
  cells: cells(every, done),
})

/** Text that the number face's spans split (#751): the innermost element that reads all of it. */
const reads = (text: string) => (_: string, el: Element | null) =>
  el !== null && el.textContent === text && ![...el.children].some((c) => c.textContent === text)
/** The numbers set in `Num` under an element. */
const nums = (el: Element) => [...el.querySelectorAll('[class*="_num_"]')].map((n) => n.textContent)

/**
 * Wednesday: two loose foods (one ticked), a folder of three (one ticked), an empty folder and a
 * pin due. 2 of 6 done.
 */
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
    trained: ['Push'],
    failed: false,
    failDays: 0,
    extras: [],
    cheatDay: null,
    foods: [
      food('a1', 'Zorbulon flakes (1 cup)', null, ['Mon']),
      food('a2', 'Quibble eggs (3)', null, ['Wed']),
      food('b1', 'Frobnut rice (1 cup)', 'Lunch box', ['Wed']),
      food('b2', 'Wibble soup (1 bowl)', 'Lunch box'),
      food('b3', 'Glimmer juice (1 glass)', 'Lunch box'),
    ],
    folders: ['Lunch box', 'Spare folder'],
    pins: [
      {
        id: 'p1',
        text: 'Vitamin Q (1 cap)',
        folder: null,
        optional: false,
        cells: cells((d) => d === 'Mon' || d === 'Wed'),
      },
    ],
    loggedDays: 1,
    editing: false,
    updatedAt: new Date().toISOString(),
  }
}

/** Every food done on Wednesday; the pin not. */
function foodsDone(): Data {
  const d = data()
  d.foods = d.foods.map((f) => ({ ...f, cells: cells(every, ['Wed']) }))
  return d
}

/** Everything done on Wednesday, the pin too. */
function allDone(): Data {
  const d = foodsDone()
  d.pins = d.pins.map((p) => ({ ...p, cells: cells((x) => x === 'Mon' || x === 'Wed', ['Wed']) }))
  return d
}

/** Eight loose foods with long names, a folder with a long name, and the pin. */
function eight(): Data {
  const d = data()
  d.foods = [
    ...Array.from({ length: 8 }, (_, i) =>
      food(`m${String(i)}`, `Zorbulon item number ${String(i)} and more words (123.4 g)`, null),
    ),
    food(
      'f1',
      'Wibble soup with a rather long invented name (1 bowl)',
      'A folder with a rather long invented name for wrapping',
    ),
  ]
  d.folders = ['A folder with a rather long invented name for wrapping']
  return d
}

type Weeks = z.input<typeof recent.output>

function history(): Weeks {
  const none = {
    trained: [],
    missed: [],
    weight: null,
    recovery: null,
    strain: null,
    sleepHours: null,
    sleepPct: null,
    extras: [],
  }
  const days = Array.from({ length: 28 }, (_, i) => {
    const date = new Date(Date.UTC(2026, 1, 9 + i)).toISOString().slice(0, 10)
    const day = DAYS[i % 7] ?? 'Mon'
    if (date === '2026-03-02') {
      return { date, day, state: 'perfect' as const, done: 4, due: 4, ...none }
    }
    if (date === '2026-03-04') {
      return { date, day, state: 'today' as const, done: 1, due: 4, ...none }
    }
    return date > '2026-03-04'
      ? { date, day, state: 'future' as const, done: null, due: null, ...none }
      : { date, day, state: 'untracked' as const, done: null, due: null, ...none }
  })
  return {
    today: '2026-03-04',
    days,
    weightUnit: null,
    training: [],
    weeks: [],
    perfectDays: 1,
    bestStreak: 1,
    donePct: 100,
    missedMost: [{ item: 'Lunch box: Frobnut rice (1 cup)', missed: 2 }],
    lately: [{ date: '2026-03-02', day: 'Mon', perfect: true, done: 4, due: 4, missed: [] }],
  }
}

/**
 * The weeks with training and weigh-ins: a fail day, a rest day, a split day that names no
 * muscle, a partial day with misses and a perfect day weighed, then today.
 */
function trainedWeeks(): Weeks {
  const w = history()
  const set = (date: string, change: Partial<Weeks['days'][number]>) => {
    w.days = w.days.map((d) => (d.date === date ? { ...d, ...change } : d))
  }
  set('2026-02-27', { state: 'partial', done: 3, due: 4, trained: ['Zumba'], missed: ['Gone'] })
  set('2026-02-28', { state: 'failed', done: 1, due: 4, missed: ['Gone'] })
  set('2026-03-01', { state: 'perfect', done: 4, due: 4, trained: ['Rest'] })
  set('2026-03-02', {
    trained: ['Pull'],
    weight: 180.44,
    recovery: 62,
    strain: 11.4,
    sleepHours: 7 + 10 / 60,
    sleepPct: 81,
  })
  set('2026-03-03', {
    state: 'partial',
    done: 2,
    due: 4,
    trained: ['Back & Traps'],
    missed: ['Lunch box: Frobnut rice (1 cup)', 'Wibble soup (1 bowl)'],
  })
  set('2026-03-04', { trained: ['Push'], weight: 179.9, strain: 3.2 })
  w.weightUnit = 'lb'
  w.training = [
    { split: 'Push', days: 1, last: '2026-03-04' },
    { split: 'Pull', days: 2, last: '2026-03-02' },
    { split: 'Rest', days: 1, last: '2026-03-01' },
  ]
  return w
}

type View = z.input<typeof day.output>

/** A day already ended as meal.day answers it: a loose food, a folder of two and a pin due. */
function pastDay(date: string, change: Partial<View> = {}): View {
  return {
    today: '2026-03-04',
    from: '2026-02-09',
    date,
    day: DAYS[(new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7] ?? 'Mon',
    state: 'ended',
    foods: [
      { id: 'r0', item: 'Zorbulon flakes (1 cup)', folder: null, optional: false, done: true },
      { id: 'r1', item: 'Frobnut rice (1 cup)', folder: 'Lunch box', optional: false, done: false },
      { id: 'r2', item: 'Wibble soup (1 bowl)', folder: 'Lunch box', optional: false, done: true },
    ],
    pins: [{ id: 'r5', item: 'Vitamin Q (1 cap)', done: false }],
    trained: [],
    failed: false,
    extras: [],
    done: 2,
    due: 4,
    ...change,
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

function show(make: () => Data = data, page = false, weeks: () => Weeks = history) {
  const mock = new MockCore()
    .handle(dashboard, () => make())
    .handle(recent, () => weeks())
    .handle(day, (input) => pastDay(input.date ?? '2026-03-04'))
    .handle(tick, (input) => pastDay(input.date))
    .handle(toggle, (input) => {
      tickSaved?.(input)
      return make()
    })
    .handle(split, () => make())
    .handle(train, (input) => ({ ok: true, result: 'Logged.', trained: input.split }))
    .handle(move, () => make())
    .handle(changePlan, () => ({ ok: true, result: 'Changed.' }))
    .handle(importPdf, () => make())
    .handle(endDay, () => ({ ok: true, result: 'Ended Wed.' }))
    .handle(failDay, (input) => ({
      ok: true,
      result: 'Counted.',
      date: '2026-03-04',
      failed: input.failed,
      failDays: 1,
    }))
    .handle(addExtra, () => ({
      ok: true,
      result: 'Logged.',
      id: 'x9',
      date: '2026-03-04',
      extras: 1,
      failed: false,
      cheat: false,
    }))
    .handle(estimateExtras, () => ({ ok: true, estimated: 1 }))
    .handle(markCheat, () => ({ ok: true, result: 'Marked.', date: '2026-03-04', failed: false }))
    .handle(removeExtra, () => ({ ok: true, result: 'Removed.', date: '2026-03-04', extras: 0 }))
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
  render(widget)
  return mock
}

const inputs = (mock: MockCore, action: string) =>
  mock.calls.filter((c) => c.action === action).map((c) => c.input)

/** Opens one of the body's three tabs: Day, Calendar or Plan. */
const tab = (name: 'Day' | 'Calendar' | 'Plan') => {
  fireEvent.click(screen.getByRole('tab', { name }))
}
/** The day the day bar shows, as its words. */
const shown = () => screen.getByTestId('day-shown').textContent
/** The day bar's week ("Show Wed 4 Mar: …"), and the calendar's grid ("Wed 4 Mar: …"). */
const strip = () => within(screen.getByRole('group', { name: 'The week' }))
const grid = () => within(screen.getByRole('region', { name: 'History' }))

/** A drag's data store, as a browser carries it from dragStart to drop. */
const transfer = () => {
  const store = new Map<string, string>()
  return {
    setData: (k: string, v: string) => store.set(k, v),
    getData: (k: string) => store.get(k) ?? '',
  }
}

/** An extra with no estimate yet. */
const extra = (id: string, food: string) => ({
  id,
  food,
  reason: null,
  time: null,
  cheat: false,
  kcal: null,
  foods: null,
})

describe('the meal widget', () => {
  it('shows the list in order: loose rows, a folder with its count, Pins last, and the bar', async () => {
    show()
    // The first render waits for the widget's reads: on a busy CI runner that can pass 1 s.
    expect(await screen.findByRole('region', { name: 'Lunch box' }, { timeout: 5000 })).toBeTruthy()
    // Five food rows and the pin, in list order; the empty folder is not on the day's list.
    const named = (els: HTMLElement[]) => els.map((el) => el.getAttribute('aria-label'))
    expect(named(screen.getAllByRole('button', { name: / on Wed$/ }))).toEqual([
      'Zorbulon flakes (1 cup) on Wed',
      'Quibble eggs (3) on Wed',
      'Tick all of Lunch box on Wed',
      'Frobnut rice (1 cup) on Wed',
      'Wibble soup (1 bowl) on Wed',
      'Glimmer juice (1 glass) on Wed',
      'Tick all of Pins on Wed',
      'Vitamin Q (1 cap) on Wed',
    ])
    // The frame is a region of its own, named as the portal is ("Meal"); under it, the folders in
    // order, then the Extra food box.
    expect(named(screen.getAllByRole('region')).filter((n) => n !== 'Meal')).toEqual([
      'Lunch box',
      'Pins',
      'Extra food',
    ])
    expect(screen.queryByText('Spare folder')).toBeNull()
    // The folder's count, its numbers in the number face (#751); the words are not.
    const lunch = screen.getByRole('region', { name: 'Lunch box' })
    expect(nums(within(lunch).getByText(reads('1 of 3')))).toEqual(['1', '3'])
    expect(
      within(screen.getByRole('region', { name: 'Pins' })).getByText(reads('0 of 1')),
    ).toBeTruthy()
    // A loose food's name and amount, struck through once ticked.
    expect(screen.getByText('Quibble eggs').style.textDecoration).toBe('line-through')
    expect(screen.getByText('Zorbulon flakes').style.textDecoration).toBe('none')
    expect(screen.getAllByText('1 cup')).toHaveLength(2)
    // The bar counts foods and due pins: 2 of 6 is 33%.
    expect(screen.getByRole('meter', { name: '2 of 6 foods' }).getAttribute('aria-valuenow')).toBe(
      '33',
    )
    expect(nums(screen.getByText(reads('2 of 6 foods')))).toEqual(['2', '6'])
    expect(screen.getByText('33%')).toBeTruthy()
    // The day bar alone names the day (#1504): the header has no status line until the day is
    // done; the streak is a chip in the number face.
    expect(screen.queryByText('Wednesday')).toBeNull()
    expect(nums(screen.getByText(reads('2 perfect days')))).toEqual(['2'])
    // The day bar is on top, on the day in progress, with its week under it.
    expect(shown()).toBe('Wed · Mar 4')
    expect(strip().getAllByRole('button')).toHaveLength(7)
    // The Day tab is open; the calendar and the plan's tools wait on their own tabs.
    expect(screen.getByRole('tab', { name: 'Day' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.queryByRole('region', { name: 'History' })).toBeNull()
    expect(screen.queryByLabelText('Change the plan or ask')).toBeNull()
    expect(screen.queryByLabelText('New food')).toBeNull()
    // The day bar is the Day tab's only: its arrows change nothing on the others (#1504).
    tab('Calendar')
    expect(screen.queryByRole('group', { name: 'Day' })).toBeNull()
    tab('Plan')
    expect(screen.queryByRole('group', { name: 'Day' })).toBeNull()
    tab('Day')
    expect(shown()).toBe('Wed · Mar 4')
  })

  it('the glance names the first unticked food with its folder and the day’s count', () => {
    expect(nextFood(dashboard.output.parse(data()))).toEqual({
      title: 'Zorbulon flakes',
      at: null,
      state: '2 of 6',
    })
    const d = data()
    d.foods[0] = food('a1', 'Zorbulon flakes (1 cup)', null, ['Wed'])
    expect(nextFood(dashboard.output.parse(d))).toEqual({
      title: 'Lunch box: Wibble soup',
      at: null,
      state: '3 of 6',
    })
    expect(nextFood(dashboard.output.parse(allDone()))).toEqual({
      title: 'Everything checked',
      at: null,
      state: 'Done',
    })
  })

  it('the compact line reads the foods done of due, the day and the streak', () => {
    expect(compactLine(dashboard.output.parse(data()), false, false)).toEqual({
      value: '2 of 6',
      state: 'Wednesday · 2 perfect days',
      tone: 'neutral',
    })
    expect(compactLine(dashboard.output.parse(allDone()), false, false)).toMatchObject({
      value: '6 of 6',
      tone: 'good',
    })
    const empty = dashboard.output.parse({ ...data(), foods: [], pins: [] })
    expect(compactLine(empty, false, false)).toMatchObject({
      value: '--',
      state: COMPACT_STATE_TEXT.empty,
    })
    expect(compactLine(undefined, true, false)).toMatchObject({
      value: '--',
      state: COMPACT_STATE_TEXT.offline,
    })
  })

  it('a folder’s circle ticks its unticked foods one cell at a time, and unticks all when complete', async () => {
    const mock = show()
    const ticks = (n: number) =>
      waitFor(() => {
        expect(inputs(mock, 'meal.toggle')).toHaveLength(n)
      })
    fireEvent.click(await screen.findByRole('button', { name: 'Tick all of Lunch box on Wed' }))
    await ticks(2)
    fireEvent.click(screen.getByRole('button', { name: 'Tick all of Pins on Wed' }))
    await ticks(3)
    expect(inputs(mock, 'meal.toggle')).toEqual([
      { day: 'Wed', id: 'b2', done: true },
      { day: 'Wed', id: 'b3', done: true },
      { day: 'Wed', id: 'p1', done: true },
    ])
    cleanup()
    const done = show(foodsDone)
    fireEvent.click(await screen.findByRole('button', { name: 'Untick all of Lunch box on Wed' }))
    await waitFor(() => {
      expect(inputs(done, 'meal.toggle')).toEqual([
        { day: 'Wed', id: 'b1', done: false },
        { day: 'Wed', id: 'b2', done: false },
        { day: 'Wed', id: 'b3', done: false },
      ])
    })
  })

  it('a food’s circle ticks that one food, loose or in a folder; the name folds a folder', async () => {
    const mock = show()
    fireEvent.click(await screen.findByRole('button', { name: 'Frobnut rice (1 cup) on Wed' }))
    fireEvent.click(screen.getByRole('button', { name: 'Zorbulon flakes (1 cup) on Wed' }))
    await waitFor(() => {
      expect(inputs(mock, 'meal.toggle')).toEqual([
        { day: 'Wed', id: 'b1', done: false },
        { day: 'Wed', id: 'a1', done: true },
      ])
    })
    fireEvent.click(screen.getByRole('button', { name: /^Lunch box/ }))
    expect(screen.queryByText('Frobnut rice')).toBeNull()
    expect(screen.getByText('Zorbulon flakes')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^Lunch box/ }))
    expect(screen.getByText('Frobnut rice')).toBeTruthy()
  })

  it('moves a food dropped on a folder into it, and one dropped on "Not in a folder" out', async () => {
    const mock = show()
    await screen.findByRole('region', { name: 'Lunch box' })
    expect(screen.queryByRole('region', { name: 'Not in a folder' })).toBeNull()
    const into = transfer()
    fireEvent.dragStart(screen.getByText('Zorbulon flakes'), { dataTransfer: into })
    // The zone shows only while dragging.
    expect(screen.getByRole('region', { name: 'Not in a folder' })).toBeTruthy()
    fireEvent.drop(screen.getByRole('region', { name: 'Lunch box' }), { dataTransfer: into })
    // The drag's end takes the zone away again.
    fireEvent.dragEnd(screen.getByText('Zorbulon flakes'))
    expect(screen.queryByRole('region', { name: 'Not in a folder' })).toBeNull()
    const out = transfer()
    fireEvent.dragStart(screen.getByText('Frobnut rice'), { dataTransfer: out })
    // One move at a time: the list takes a drop again once the first has landed.
    const zone = await screen.findByRole('region', { name: 'Not in a folder' })
    fireEvent.drop(zone, { dataTransfer: out })
    expect(screen.queryByRole('region', { name: 'Not in a folder' })).toBeNull()
    await waitFor(() => {
      expect(inputs(mock, 'meal.move')).toEqual([
        { id: 'a1', to: 'Lunch box' },
        { id: 'b1', to: null },
      ])
    })
    // The pins take no drop, and a pin can't be dragged.
    expect(screen.getByText('Vitamin Q').closest('[draggable]')?.getAttribute('draggable')).toBe(
      'false',
    )
    // In the edit section every folder takes a drop, the empty one too, once the last move landed.
    tab('Plan')
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '+ Add food' }).hasAttribute('disabled')).toBe(
        false,
      )
    })
    const fill = transfer()
    fireEvent.dragStart(screen.getByText('Quibble eggs (3)'), { dataTransfer: fill })
    fireEvent.drop(screen.getByRole('region', { name: 'Folder Spare folder' }), {
      dataTransfer: fill,
    })
    await waitFor(() => {
      expect(inputs(mock, 'meal.move').at(-1)).toEqual({ id: 'a2', to: 'Spare folder' })
    })
  })

  it('edits the list on the Plan tab: add a food, a folder, rename and remove on a second tap', async () => {
    const mock = show()
    await screen.findByRole('region', { name: 'Lunch box' })
    tab('Plan')
    // Every folder is here, the empty one too, and every food.
    expect(screen.getByRole('region', { name: 'Folder Spare folder' })).toBeTruthy()
    expect(screen.getByText('Empty: drag a food here.')).toBeTruthy()
    const calls = () => inputs(mock, 'meal.change_plan')
    /** One change at a time: every control waits, disabled, for the last one to land. */
    const landed = (n: number) =>
      waitFor(() => {
        expect(calls()).toHaveLength(n)
        expect(screen.getByRole('button', { name: '+ Add food' }).hasAttribute('disabled')).toBe(
          false,
        )
      })
    fireEvent.change(screen.getByLabelText('New food'), {
      target: { value: 'Snorkel beans (2 tbsp)' },
    })
    fireEvent.click(screen.getByRole('button', { name: '+ Add food' }))
    await landed(1)
    fireEvent.change(screen.getByLabelText('New folder name'), { target: { value: 'Supper' } })
    fireEvent.click(screen.getByRole('button', { name: 'New folder' }))
    await landed(2)
    fireEvent.click(screen.getByRole('button', { name: 'Rename Lunch box' }))
    fireEvent.change(screen.getByLabelText('New name for Lunch box'), {
      target: { value: 'Midday box' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await landed(3)
    // Removes take two taps: the first arms the control and says so. The controls are quiet
    // until pointed at, and a remove takes the bad tone only once armed.
    const removeFolder = () => screen.getByRole('button', { name: 'Remove folder Spare folder' })
    const rename = screen.getByRole('button', { name: 'Rename Spare folder' })
    expect(rename.style.color).toBe('var(--wb-text-muted)')
    fireEvent.mouseEnter(rename)
    expect(rename.style.color).toBe('var(--wb-control-primary)')
    expect(removeFolder().style.color).toBe('var(--wb-text-muted)')
    fireEvent.mouseEnter(removeFolder())
    expect(removeFolder().style.color).toBe('var(--wb-text)')
    fireEvent.click(removeFolder())
    expect(removeFolder().textContent).toBe('Tap again to remove')
    expect(removeFolder().style.color).toBe('var(--wb-tone-bad)')
    expect(calls()).toHaveLength(3)
    fireEvent.click(removeFolder())
    await landed(4)
    const removeSoup = () => screen.getByRole('button', { name: 'Remove Wibble soup (1 bowl)' })
    fireEvent.click(removeSoup())
    fireEvent.click(removeSoup())
    await landed(5)
    await waitFor(() => {
      expect(calls()).toEqual([
        { changes: [{ op: 'add_item', text: 'Snorkel beans (2 tbsp)' }] },
        { changes: [{ op: 'add_folder', folder: 'Supper' }] },
        { changes: [{ op: 'rename_folder', folder: 'Lunch box', text: 'Midday box' }] },
        { changes: [{ op: 'remove_folder', folder: 'Spare folder' }] },
        // A food goes by its id, so a stale list never removes another by a part of its name.
        { changes: [{ op: 'remove_item', id: 'b2' }] },
      ])
    })
    // One tap on a loose food's remove arms it and removes nothing.
    fireEvent.click(screen.getByRole('button', { name: 'Remove Quibble eggs (3)' }))
    expect(screen.getByRole('button', { name: 'Remove Quibble eggs (3)' }).textContent).toBe(
      'Tap again to remove',
    )
    expect(inputs(mock, 'meal.change_plan')).toHaveLength(5)
    // The AI box is untouched by the edit section.
    expect(inputs(mock, 'meal.edit_plan')).toEqual([])
  })

  it('keeps what was typed when a change is refused, and clears it once one lands (WG-23)', async () => {
    let refuse = true
    const mock = show().handle(changePlan, () => {
      if (refuse) throw new MockActionError('exists', 'That food is on the list already.', 409)
      return { ok: true, result: 'Changed.' }
    })
    await screen.findByRole('region', { name: 'Lunch box' })
    tab('Plan')
    const field = screen.getByLabelText<HTMLInputElement>('New food')
    fireEvent.change(field, { target: { value: 'Snorkel beans (2 tbsp)' } })
    fireEvent.click(screen.getByRole('button', { name: '+ Add food' }))
    expect((await screen.findByRole('alert')).textContent).toBe('That food is on the list already.')
    expect(field.value).toBe('Snorkel beans (2 tbsp)')
    refuse = false
    fireEvent.click(screen.getByRole('button', { name: '+ Add food' }))
    await waitFor(() => {
      expect(field.value).toBe('')
    })
    expect(inputs(mock, 'meal.change_plan')).toHaveLength(2)
  })

  it('says everything checked when the day is complete, and nothing due with an empty list', async () => {
    show(allDone)
    expect(await screen.findByText('Everything checked')).toBeTruthy()
    cleanup()
    show(() => ({ ...data(), foods: [], folders: ['Spare folder'], pins: [] }))
    expect(
      await screen.findByText('Nothing due today. Add a food, or load a plan, on the Plan tab.'),
    ).toBeTruthy()
  })

  it('sets no width over 340 px and clips no unwrapped text, a long plan, every tab and a past day', async () => {
    show(eight)
    expect(await screen.findAllByRole('button', { name: /^Zorbulon item number \d/ })).toHaveLength(
      8,
    )
    expect(screen.getByRole('region', { name: 'Pins' })).toBeTruthy()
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
    tab('Calendar')
    expect(await screen.findByRole('region', { name: 'History' })).toBeTruthy()
    fits()
    tab('Plan')
    expect(screen.getByLabelText('New food')).toBeTruthy()
    fits()
    tab('Day')
    fireEvent.click(screen.getByRole('button', { name: 'Previous day' }))
    expect(await screen.findByRole('meter', { name: '2 of 4 foods on Tue' })).toBeTruthy()
    fits()
  })

  it('leaves optional foods out of a folder’s count, as the bar and the streak do', async () => {
    show(() => {
      const d = allDone()
      d.foods.push({ ...food('b9', 'Extra wobble (optional)', 'Lunch box'), optional: true })
      return d
    })
    expect(await screen.findByText('Everything checked')).toBeTruthy()
    expect(
      within(screen.getByRole('region', { name: 'Lunch box' })).getByText(reads('3 of 3')),
    ).toBeTruthy()
    expect(screen.getByRole('meter', { name: '6 of 6 foods' })).toBeTruthy()
  })

  it('says so when a tick from a folder’s circle fails, and stops there', async () => {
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
    fireEvent.click(await screen.findByRole('button', { name: 'Tick all of Lunch box on Wed' }))
    expect(await screen.findByText(/Zorbulon refused the tick/)).toBeTruthy()
    expect(calls).toBe(1)
  })

  it('has no colour values in its source, only the family’s tokens', () => {
    const dir = join(import.meta.dirname, '..', 'ui')
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.tsx'))) {
      const src = readFileSync(join(dir, file), 'utf8')
      // A colour sits in a string ('#fff', 'rgb(...)', '1px solid #fff'); "(#358)" in a comment
      // is an issue.
      expect(src, file).not.toMatch(/rgba?\(|hsla?\(|['"`\s]#[0-9a-f]{3,8}\b/i)
    }
  })

  it('logs the day’s training from the chips under the bar, and a past day’s with its date', async () => {
    const mock = show()
    const chips = within(await screen.findByRole('group', { name: 'Trained today' }))
    expect(chips.getByRole('button', { name: 'Push' }).getAttribute('aria-pressed')).toBe('true')
    // The split has no rest day of its own, so Rest is added after it. Each tap waits for the
    // last to land (the chips are off while one is saving).
    const tap = async (name: string, n: number) => {
      await waitFor(() => {
        expect(chips.getByRole('button', { name }).hasAttribute('disabled')).toBe(false)
      })
      fireEvent.click(chips.getByRole('button', { name }))
      await waitFor(() => {
        expect(inputs(mock, 'meal.train')).toHaveLength(n)
      })
    }
    await tap('Pull', 1)
    await tap('Rest', 2)
    await tap('Push', 3)
    expect(inputs(mock, 'meal.train')).toEqual([
      { split: ['Push', 'Pull'] },
      { split: ['Rest'] },
      { split: [] },
    ])
    // The day's figure sits beside the chips.
    expect(document.querySelector('svg[data-view="front"]')).not.toBeNull()
    // A day already ended has chips of its own: a tap saves with that day's date.
    fireEvent.click(screen.getByRole('button', { name: 'Previous day' }))
    const past = within(await screen.findByRole('group', { name: 'Trained on Tuesday' }))
    expect(screen.queryByRole('group', { name: 'Trained today' })).toBeNull()
    fireEvent.click(past.getByRole('button', { name: 'Pull' }))
    await waitFor(() => {
      expect(inputs(mock, 'meal.train').at(-1)).toEqual({ split: ['Pull'], date: '2026-03-03' })
    })
  })

  it('steps through the days with the day bar: arrows, keys, the week and Today', async () => {
    const mock = show()
    await screen.findByRole('region', { name: 'Lunch box' })
    // The week under the bar: today marked, how each day went in its words, days to come off.
    const wed = strip().getByRole('button', { name: 'Show Wed 4 Mar: today, 1 of 4' })
    expect(wed.getAttribute('aria-pressed')).toBe('true')
    expect(
      strip()
        .getByRole('button', { name: /^Show Thu 5 Mar: / })
        .hasAttribute('disabled'),
    ).toBe(true)
    expect(screen.getByRole('button', { name: 'Next day' }).hasAttribute('disabled')).toBe(true)
    expect(screen.queryByRole('button', { name: 'Today' })).toBeNull()

    // Back a day with the arrow: that day's list, read through meal.day, and the status line.
    fireEvent.click(screen.getByRole('button', { name: 'Previous day' }))
    expect(shown()).toBe('Tue · Mar 3')
    expect(await screen.findByRole('meter', { name: '2 of 4 foods on Tue' })).toBeTruthy()
    // The bar names the past day; the header doesn't again.
    expect(screen.queryByText('Tuesday · Mar 3')).toBeNull()
    expect(inputs(mock, 'meal.day')).toEqual([{ date: '2026-03-03' }])
    expect(
      strip()
        .getByRole('button', { name: /^Show Tue 3 Mar: / })
        .getAttribute('aria-pressed'),
    ).toBe('true')
    // Its folder and its pins, as the day in progress has them.
    expect(
      within(screen.getByRole('region', { name: 'Lunch box' })).getByText(reads('1 of 2')),
    ).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Vitamin Q (1 cap) on Tue' })).toBeTruthy()

    // The Left and Right keys step a day while the bar has the focus.
    const bar = screen.getByRole('group', { name: 'Day' })
    fireEvent.keyDown(bar, { key: 'ArrowLeft' })
    expect(shown()).toBe('Mon · Mar 2')
    fireEvent.keyDown(bar, { key: 'ArrowRight' })
    expect(shown()).toBe('Tue · Mar 3')

    // A tick on a past day goes to meal.tick with that day's date, never to the week's toggle.
    fireEvent.click(await screen.findByRole('button', { name: 'Frobnut rice (1 cup) on Tue' }))
    await waitFor(() => {
      expect(inputs(mock, 'meal.tick')).toEqual([{ date: '2026-03-03', id: 'r1', done: true }])
    })
    expect(inputs(mock, 'meal.toggle')).toEqual([])
    // No End day on a day already ended; its Fail day switch is there.
    expect(screen.queryByRole('button', { name: /^End / })).toBeNull()
    expect(screen.getByRole('switch', { name: 'Fail day' })).toBeTruthy()

    // A day of the week by its button, then Today comes back to the day in progress.
    fireEvent.click(strip().getByRole('button', { name: /^Show Mon 2 Mar: / }))
    expect(shown()).toBe('Mon · Mar 2')
    fireEvent.click(screen.getByRole('button', { name: 'Today' }))
    expect(shown()).toBe('Wed · Mar 4')
    expect(screen.getByRole('meter', { name: '2 of 6 foods' })).toBeTruthy()
    expect(screen.queryByText('Wednesday')).toBeNull()

    // The arrows stop at the calendar's first day.
    for (let i = 0; i < 40; i++) fireEvent.keyDown(bar, { key: 'ArrowLeft' })
    expect(shown()).toBe('Mon · Feb 9')
    expect(screen.getByRole('button', { name: 'Previous day' }).hasAttribute('disabled')).toBe(true)
  })

  it('logs extra food on a past day with that day’s date', async () => {
    const mock = show()
    mock.handle(day, (input) =>
      pastDay(input.date ?? '2026-03-04', {
        failed: true,
        extras: [extra('x1', 'Frobnut bar')],
      }),
    )
    await screen.findByRole('region', { name: 'Lunch box' })
    fireEvent.click(screen.getByRole('button', { name: 'Previous day' }))
    await screen.findByRole('meter', { name: '2 of 4 foods on Tue' })
    const box = screen.getByRole('region', { name: 'Extra food' })
    // The day has ended with an extra: it is a fail day already, not one "when it ends".
    expect(within(box).getByText('Frobnut bar')).toBeTruthy()
    expect(within(box).getByText('Tuesday is a fail day')).toBeTruthy()
    fireEvent.change(within(box).getByLabelText('Extra food eaten'), {
      target: { value: 'Zorbulon cookies (2)' },
    })
    fireEvent.click(within(box).getByRole('button', { name: '+ Add' }))
    await waitFor(() => {
      expect(inputs(mock, 'meal.add_extra')).toEqual([
        { food: 'Zorbulon cookies (2)', date: '2026-03-03' },
      ])
    })
  })

  it('changes the plan or asks from the box on the Plan tab', async () => {
    const mock = show()
    await screen.findByRole('region', { name: 'Lunch box' })
    tab('Plan')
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

  it('shows no streak chip at 0 days, and "1 perfect day" from one (#1076, #1435)', async () => {
    const chip = () => screen.queryByTitle(/^Perfect days in a row/)
    show(() => ({ ...data(), streak: 0 }))
    await screen.findByRole('region', { name: 'Lunch box' }, { timeout: 5000 })
    expect(chip()).toBeNull()
    expect(screen.queryByText(reads('0 days'))).toBeNull()
    cleanup()
    client?.close()
    show(() => ({ ...data(), streak: 1 }))
    await screen.findByRole('region', { name: 'Lunch box' }, { timeout: 5000 })
    expect(chip()?.textContent).toBe('1 perfect day')
    expect(nums(screen.getByText(reads('1 perfect day')))).toEqual(['1'])
  })

  it('dismisses the plan box’s reply with its ✕ (#1076)', async () => {
    show()
    await screen.findByRole('region', { name: 'Lunch box' }, { timeout: 5000 })
    tab('Plan')
    fireEvent.change(screen.getByLabelText('Change the plan or ask'), {
      target: { value: 'toast instead of flakes' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Change' }))
    expect(await screen.findByText('Swapped flakes for toast.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss the reply' }))
    expect(screen.queryByText('Swapped flakes for toast.')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Dismiss the reply' })).toBeNull()
  })

  it('folds the reply to its first line after a minute; "more" opens it, a new one starts open (#1076)', async () => {
    // Only the timers are fake, and they move with real time too, so the reads still resolve.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
    try {
      const mock = show()
      mock.handle(ask, () => ({ ok: true, answer: 'You skip the rice.\nAnd the soup on Fridays.' }))
      await screen.findByRole('region', { name: 'Lunch box' }, { timeout: 5000 })
      tab('Plan')
      const box = screen.getByLabelText('Change the plan or ask')
      const ask1 = () => {
        fireEvent.change(box, { target: { value: 'what do I miss?' } })
        fireEvent.submit(box)
      }
      const rest = () => screen.queryByText(/And the soup on Fridays\./)
      ask1()
      expect((await screen.findByText(/And the soup on Fridays\./)).textContent).toBe(
        'You skip the rice.\nAnd the soup on Fridays.',
      )
      expect(screen.queryByRole('button', { name: 'more' })).toBeNull()
      act(() => {
        vi.advanceTimersByTime(55_000)
      })
      expect(rest()).toBeTruthy()
      act(() => {
        vi.advanceTimersByTime(5_000)
      })
      // Folded: the first line only, and "more" to open it.
      expect(rest()).toBeNull()
      expect(screen.getByText('You skip the rice.')).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'more' }))
      expect(rest()?.textContent).toBe('You skip the rice.\nAnd the soup on Fridays.')
      expect(screen.queryByRole('button', { name: 'more' })).toBeNull()
      // Opened by hand, it stays open; and a new reply starts whole.
      act(() => {
        vi.advanceTimersByTime(120_000)
      })
      expect(rest()).toBeTruthy()
      mock.handle(ask, () => ({ ok: true, answer: 'Two things.\nThe rice and the soup.' }))
      ask1()
      expect((await screen.findByText(/The rice and the soup\./)).textContent).toBe(
        'Two things.\nThe rice and the soup.',
      )
      expect(screen.queryByRole('button', { name: 'more' })).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('ends the day from the Day tab with no fold, and clears the week on Plan only on a second tap', async () => {
    const mock = show()
    await screen.findByRole('region', { name: 'Lunch box' })
    fireEvent.click(screen.getByRole('button', { name: 'End Wed' }))
    tab('Plan')
    fireEvent.click(screen.getByRole('button', { name: 'Clear this week' }))
    expect(inputs(mock, 'meal.clear_week')).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Tap again to clear' }))
    await waitFor(() => {
      expect(inputs(mock, 'meal.end_day')).toEqual([{}])
      expect(inputs(mock, 'meal.clear_week')).toEqual([{}])
    })
  })

  it('says what End day did on the result line, with Undo that takes it back (#1435)', async () => {
    const mock = show().handle(undoEndDay, () => ({
      ok: true,
      result: '↩ Undone. Wed is back in progress.',
    }))
    await screen.findByRole('region', { name: 'Lunch box' })
    fireEvent.click(screen.getByRole('button', { name: 'End Wed' }))
    expect((await screen.findByRole('status')).textContent).toBe('Ended Wed. Undo')
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toBe('↩ Undone. Wed is back in progress.')
    })
    expect(inputs(mock, 'meal.undo_end_day')).toEqual([{}])
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it('counts the day as a fail day beside End day, says the 7 days’ count, and takes it back', async () => {
    const mock = show()
    await screen.findByRole('region', { name: 'Lunch box' })
    // Beside End day, with no fold to open; the header has no chip yet.
    expect(screen.getByText('0 fail days in the last 7 days')).toBeTruthy()
    expect(screen.queryByTitle(/is a fail day/)).toBeNull()
    const off = screen.getByRole('switch', { name: 'Fail day' })
    expect(off.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(off)
    await waitFor(() => {
      expect(inputs(mock, 'meal.fail_day')).toEqual([{ failed: true }])
    })
    cleanup()

    // A fail day: the header says so, and the switch takes it back.
    const failed = show(() => ({ ...data(), failed: true, failDays: 2 }))
    expect(
      await screen.findByTitle('Wednesday is a fail day (its Fail day switch takes it back)'),
    ).toBeTruthy()
    expect(screen.getByText('2 fail days in the last 7 days')).toBeTruthy()
    const on = screen.getByRole('switch', { name: 'Fail day' })
    expect(on.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(on)
    await waitFor(() => {
      expect(inputs(failed, 'meal.fail_day')).toEqual([{ failed: false }])
    })
  })

  it('logs a sentence of extra food, shows its foods and calories, and turns one into the cheat meal', async () => {
    const mock = show()
    const box = await screen.findByRole('region', { name: 'Extra food' })
    expect(screen.queryByText(/counts as a fail day/)).toBeNull()
    const typed = within(box).getByLabelText<HTMLInputElement>('Extra food eaten')
    fireEvent.change(typed, { target: { value: ' 2 zorbulon cookies and a fizz ' } })
    fireEvent.click(within(box).getByRole('button', { name: '+ Add' }))
    // Saved in the owner's words, then estimated; the box empties once it is saved.
    await waitFor(() => {
      expect(inputs(mock, 'meal.add_extra')).toEqual([{ food: '2 zorbulon cookies and a fizz' }])
      expect(inputs(mock, 'meal.estimate_extras')).toEqual([{}])
    })
    expect(typed.value).toBe('')
    // A save that fails keeps the words.
    mock.handle(addExtra, () => {
      throw new Error('down')
    })
    fireEvent.change(typed, { target: { value: 'wibble cake' } })
    fireEvent.click(within(box).getByRole('button', { name: '+ Add' }))
    expect(await within(box).findByRole('alert')).toBeTruthy()
    expect(typed.value).toBe('wibble cake')
    cleanup()

    // A day with extras: their foods and calories, and the line that says what it means.
    const eaten = show(() => ({
      ...data(),
      extras: [
        {
          ...extra('x1', '2 zorbulon cookies and a fizz'),
          reason: 'bored' as const,
          time: '20:14',
          kcal: 540,
          foods: [
            { name: 'zorbulon cookie', amount: 2, kcalEach: 200 },
            { name: 'fizz', amount: 1, kcalEach: 140 },
          ],
        },
        extra('x2', 'Frobnut bar'),
      ],
    }))
    const list = await screen.findByRole('region', { name: 'Extra food' })
    expect(within(list).getByText('2 × zorbulon cookie, fizz')).toBeTruthy()
    expect(within(list).getByText(reads('about 540 cal'))).toBeTruthy()
    expect(within(list).getByText('20:14 · Bored')).toBeTruthy()
    // One with no estimate keeps the owner's words, and can be asked about again.
    expect(within(list).getByRole('button', { name: 'Estimate Frobnut bar' })).toBeTruthy()
    expect(within(list).getByText('Wednesday counts as a fail day when it ends')).toBeTruthy()
    fireEvent.click(within(list).getByRole('button', { name: 'Cheat meal: Frobnut bar' }))
    await waitFor(() => {
      expect(inputs(eaten, 'meal.mark_cheat')).toEqual([{ id: 'x2', cheat: true }])
    })
    fireEvent.click(within(list).getByRole('button', { name: 'Remove Frobnut bar' }))
    await waitFor(() => {
      expect(inputs(eaten, 'meal.remove_extra')).toEqual([{ id: 'x2' }])
    })
  })

  it('the Fail days tile shows the last 7 days’ count and opens the body on a press', async () => {
    expect(cards.fails).toBe(FailTile)
    const mock = new MockCore().handle(failDaysRead, (input) => ({
      ok: true,
      today: '2026-03-04',
      failedToday: true,
      days: input.days,
      count: 2,
      dates: ['2026-03-04', '2026-03-01'],
      total: 5,
    }))
    client = mock.client({ plugin: 'meal' })
    const expand = vi.fn()
    render(
      <CoreProvider client={client}>
        <SlotCardContext.Provider value={{ expand }}>
          <FailTile />
        </SlotCardContext.Provider>
      </CoreProvider>,
    )
    expect(await screen.findByText('fail days in 7 days')).toBeTruthy()
    expect(screen.getByText('Today is a fail day')).toBeTruthy()
    const tile = screen.getByRole('button', { name: /Open Meal|fail days/ })
    expect(nums(tile)).toEqual(['2'])
    expect(inputs(mock, 'meal.fail_days')).toEqual([{ days: 7 }])
    fireEvent.click(tile)
    expect(expand).toHaveBeenCalledOnce()
  })

  it('sends a picked PDF to the import', async () => {
    const mock = show()
    await screen.findByRole('region', { name: 'Lunch box' })
    tab('Plan')
    const file = new File(['%PDF-1.7 synthetic'], 'plan.pdf', { type: 'application/pdf' })
    fireEvent.change(screen.getByLabelText('Plan PDF'), { target: { files: [file] } })
    expect(await screen.findByText('New plan loaded ✓')).toBeTruthy()
    expect(inputs(mock, 'meal.import_pdf')).toEqual([{ pdf: btoa('%PDF-1.7 synthetic') }])
  })
})

describe('the calendar on its tab', () => {
  /** A day's button on the calendar, by the start of its words. */
  const dayButton = (start: string) =>
    grid().getByRole('button', { name: new RegExp(`^${start}: `) })
  /** The shown day's facts line on the Day tab, as its words. */
  const facts = () => screen.getByTestId('day-facts')
  /** The plates lit in the accent under an element. */
  const lit = (el: Element) => el.querySelectorAll('path[fill="var(--wb-tone-info)"]').length

  it('opens a pressed day on the Day tab: its list, and its state, weigh-in and recovery on one line', async () => {
    const mock = show(data, false, trainedWeeks)
    await screen.findByRole('region', { name: 'Lunch box' })
    // Today's facts: no state (its bar says it), the weigh-in, and only the parts WHOOP has.
    expect(facts().textContent).toBe('Weight 179.9 lb · Strain 3.2')
    tab('Calendar')
    expect(dayButton('Wed 4 Mar').getAttribute('aria-pressed')).toBe('true')
    expect(dayButton('Tue 3 Mar').getAttribute('aria-label')).toBe(
      'Tue 3 Mar: partly done, 2 of 4, trained Back & Traps',
    )

    // A press lands on the Day tab, on that day, with its list.
    fireEvent.click(dayButton('Tue 3 Mar'))
    expect(screen.getByRole('tab', { name: 'Day' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.queryByRole('region', { name: 'History' })).toBeNull()
    expect(shown()).toBe('Tue · Mar 3')
    expect(await screen.findByRole('meter', { name: '2 of 4 foods on Tue' })).toBeTruthy()
    expect(inputs(mock, 'meal.day')).toEqual([{ date: '2026-03-03' }])
    // No weigh-in and nothing from WHOOP that day: the line is how it went, alone.
    expect(facts().textContent).toBe('2 of 4')
    tab('Calendar')
    expect(dayButton('Tue 3 Mar').getAttribute('aria-pressed')).toBe('true')
    expect(dayButton('Wed 4 Mar').getAttribute('aria-pressed')).toBe('false')

    fireEvent.click(dayButton('Mon 2 Mar'))
    // WHOOP's numbers in the number face, the recovery in its zone (62: yellow).
    expect(facts().textContent).toBe(
      'Perfect · Weight 180.4 lb · Recovery 62% · Sleep 7 h 10 min · Strain 11.4',
    )
    expect(nums(facts())).toEqual(['180.4', '62', '7', '10', '11.4'])
    expect(within(facts()).getByText('62').closest('[style*="--wb-tone-warn"]')).not.toBeNull()
    expect(within(facts()).getByText('Perfect').style.color).toBe('var(--wb-tone-good)')
    tab('Calendar')
    expect(dayButton('Mon 2 Mar').getAttribute('aria-label')).toBe(
      'Mon 2 Mar: perfect, 4 of 4, trained Pull, 180.4 lb, recovery 62%, sleep 7 h 10 min, strain 11.4',
    )

    // A fail day of last week opens too: the line and the header's chip say it, and the figure
    // beside the chips stays the day's training.
    fireEvent.click(dayButton('Sat 28 Feb'))
    expect(shown()).toBe('Sat · Feb 28')
    expect(facts().textContent).toBe('Fail day')
    expect(
      screen.getByTitle('Saturday is a fail day (its Fail day switch takes it back)'),
    ).toBeTruthy()
    await waitFor(() => {
      expect(document.querySelector('svg[data-view="front"]')).not.toBeNull()
    })
    expect(document.querySelector('svg[data-view="fail"]')).toBeNull()
    expect(inputs(mock, 'meal.toggle')).toEqual([])
  })

  it('draws each day’s figure by what it was, and leaves a day to come disabled', async () => {
    show(data, false, trainedWeeks)
    await screen.findByRole('region', { name: 'Lunch box' })
    tab('Calendar')
    await screen.findByRole('region', { name: 'History' })
    // A split day lights its muscles, front and back: "Back & Traps" the traps' two plates in
    // front, and behind the traps, the mid back, the two lats and the lower back.
    const tue = dayButton('Tue 3 Mar')
    expect(tue.querySelector('svg[data-view="front"]')).not.toBeNull()
    expect(tue.querySelector('svg[data-view="back"]')).not.toBeNull()
    expect(lit(tue)).toBe(7)
    // A name that lights nothing lights everything, faint.
    const fri = dayButton('Fri 27 Feb')
    expect(fri.querySelector<SVGElement>('svg[data-view="front"]')?.style.opacity).toBe('0.6')
    expect(lit(fri)).toBeGreaterThan(lit(tue))
    expect(dayButton('Sun 1 Mar').querySelector('svg[data-view="rest"]')).not.toBeNull()
    // A fail day keeps its body figure, with the heavy figure as a mark in its corner.
    const sat = dayButton('Sat 28 Feb')
    expect(sat.querySelector('svg[data-view="fail"]')).not.toBeNull()
    expect(sat.querySelector('svg[data-view="front"]')).not.toBeNull()
    // A day not tracked has no figure and can still be pressed; a day to come can't.
    const untracked = dayButton('Tue 24 Feb')
    expect(untracked.querySelector('svg')).toBeNull()
    expect(untracked.hasAttribute('disabled')).toBe(false)
    const thu = dayButton('Thu 5 Mar')
    expect(thu.hasAttribute('disabled')).toBe(true)
    expect(thu.querySelector('svg')).toBeNull()
  })

  it('puts a past day’s training and fail day right on the Day tab, and the grid shows it at once', async () => {
    let weeks = trainedWeeks()
    const put = (date: string | undefined, change: Partial<Weeks['days'][number]>) => {
      weeks = { ...weeks, days: weeks.days.map((d) => (d.date === date ? { ...d, ...change } : d)) }
    }
    const mock = show(data, false, () => weeks)
    // The day as meal.day answers it follows what the writes below put right.
    mock.handle(day, (input) => {
      const d = weeks.days.find((x) => x.date === input.date)
      return pastDay(input.date ?? '2026-03-04', {
        state: 'untracked',
        trained: d?.trained ?? [],
        failed: d?.state === 'failed',
      })
    })
    mock.handle(train, (input) => {
      put(input.date, { trained: input.split })
      return { ok: true, result: 'Logged.', trained: input.split }
    })
    mock.handle(failDay, (input) => {
      put(input.date, { state: input.failed ? 'failed' : 'untracked' })
      return {
        ok: true,
        result: 'Counted.',
        date: input.date ?? '2026-03-04',
        failed: input.failed,
        failDays: 1,
      }
    })
    await screen.findByRole('region', { name: 'Lunch box' })
    // Today's chips are named for today, and its switch is off.
    expect(screen.queryByRole('group', { name: /^Trained on/ })).toBeNull()
    tab('Calendar')
    // A day not tracked: a chip logs its training, and its cell shows the figure at once.
    fireEvent.click(dayButton('Tue 24 Feb'))
    expect(facts().textContent).toBe('Not tracked')
    const chips = within(await screen.findByRole('group', { name: 'Trained on Tuesday' }))
    expect(chips.getAllByRole('button').map((b) => b.textContent)).toEqual(['Push', 'Pull', 'Rest'])
    fireEvent.click(chips.getByRole('button', { name: 'Pull' }))
    await waitFor(() => {
      expect(inputs(mock, 'meal.train')).toEqual([{ split: ['Pull'], date: '2026-02-24' }])
    })
    tab('Calendar')
    await waitFor(() => {
      expect(dayButton('Tue 24 Feb').getAttribute('aria-label')).toBe(
        'Tue 24 Feb: not tracked, trained Pull',
      )
    })
    expect(lit(dayButton('Tue 24 Feb'))).toBeGreaterThan(0)
    // Its Fail day switch, back on the Day tab: the bar still shows that day.
    tab('Day')
    expect(shown()).toBe('Tue · Feb 24')
    const fail = await screen.findByRole('switch', { name: 'Fail day' })
    expect(fail.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(fail)
    await waitFor(() => {
      expect(screen.getByRole('switch', { name: 'Fail day' }).getAttribute('aria-checked')).toBe(
        'true',
      )
    })
    expect(inputs(mock, 'meal.fail_day')).toEqual([{ failed: true, date: '2026-02-24' }])
    tab('Calendar')
    // The fail day is marked, and what was trained on it stays lit.
    expect(dayButton('Tue 24 Feb').querySelector('svg[data-view="fail"]')).not.toBeNull()
    expect(lit(dayButton('Tue 24 Feb'))).toBeGreaterThan(0)
  })

  it('lists the training over the four weeks, and says how to log it when there is none', async () => {
    show(data, false, trainedWeeks)
    await screen.findByRole('region', { name: 'Lunch box' })
    tab('Calendar')
    const rows = within(await screen.findByRole('region', { name: 'Training, last four weeks' }))
    expect(rows.getByText('Push')).toBeTruthy()
    expect(rows.getByText(reads('2 days'))).toBeTruthy()
    expect(rows.getByText('Mon 2')).toBeTruthy()
    expect(rows.getByText('Wed 4')).toBeTruthy()
    expect(
      screen
        .getByRole('region', { name: 'Training, last four weeks' })
        .querySelector('svg[data-view="rest"]'),
    ).not.toBeNull()
    cleanup()
    show()
    await screen.findByRole('region', { name: 'Lunch box' })
    // Weight and WHOOP off: today has no facts line at all.
    expect(screen.queryByTestId('day-facts')).toBeNull()
    tab('Calendar')
    expect(
      await screen.findByText(
        'No training logged yet. Tap what you trained under the checklist, or tell Silas.',
      ),
    ).toBeTruthy()
  })
})

describe('the body growing to its page', () => {
  it('paints the calendar in its first frame when the pane grows, never "Loading…"', async () => {
    const mock = new MockCore().handle(dashboard, () => data()).handle(recent, () => trainedWeeks())
    const core = mock.client({ plugin: 'meal' })
    client = core
    const at = (page: boolean) => (
      <CoreProvider client={core}>
        <WidgetPageContext.Provider value={{ page, popIn: () => undefined }}>
          <Widget />
        </WidgetPageContext.Provider>
      </CoreProvider>
    )
    const view = render(at(false))
    await screen.findByRole('region', { name: 'Lunch box' })
    // In the pane with the Calendar tab shut, the four weeks are read already, once.
    await waitFor(() => {
      expect(inputs(mock, 'meal.recent')).toEqual([{}])
    })
    await act(async () => {
      await new Promise((done) => setTimeout(done, 20))
    })
    view.rerender(at(true))
    // The grown page's first frame: the calendar's days, and no loading text.
    expect(screen.getByTestId('meal-page')).toBeTruthy()
    expect(screen.queryByText('Loading…')).toBeNull()
    expect(grid().getByRole('button', { name: /^Wed 4 Mar: / })).toBeTruthy()
  })
})

describe('the body figure', () => {
  /** The plates a day's names light, by view, path and side (a twin is a plate of its own). */
  const litPlates = (names: string[]) => {
    const { container, unmount } = render(<BodyPair lit={new Set(musclesOf(names))} height={132} />)
    const plates = [...container.querySelectorAll('path[fill="var(--wb-tone-info)"]')].map(
      (p) =>
        `${p.closest('svg')?.getAttribute('data-view') ?? ''}|${p.getAttribute('d') ?? ''}|${p.getAttribute('transform') ?? ''}`,
    )
    unmount()
    return plates
  }

  it('lights different plates for a pull day and a back day, and a push day and a chest day', () => {
    // Pull: the traps (two in front, one behind), the rear delts, the lats, the mid back and
    // the biceps. Back: the lats, the mid back and the lower back.
    expect(litPlates(['Pull'])).toHaveLength(10)
    expect(litPlates(['Back'])).toHaveLength(4)
    expect(litPlates(['Pull'])).not.toEqual(expect.arrayContaining(litPlates(['Back'])))
    // Push: the front delts, the chest and the triceps; Chest: the chest alone.
    expect(litPlates(['Push'])).toHaveLength(6)
    expect(litPlates(['Chest'])).toHaveLength(2)
    expect(litPlates(['Push'])).not.toEqual(litPlates(['Chest']))
  })

  it('lights the rear delts, the lats, the lower back and the obliques apart; a region all of it', () => {
    expect(litPlates(['Rear delts'])).toHaveLength(2)
    expect(litPlates(['Lats'])).toHaveLength(2)
    expect(litPlates(['Lower back'])).toHaveLength(1)
    // The obliques in front and behind.
    expect(litPlates(['Obliques'])).toHaveLength(4)
    // Each part of them is in the region's plates.
    for (const [region, parts] of [
      ['Shoulders', ['Front delts', 'Rear delts']],
      ['Back', ['Lats', 'Lower back']],
      ['Core', ['Abs', 'Obliques']],
    ] as const) {
      expect(litPlates([region])).toEqual(
        expect.arrayContaining(parts.flatMap((p) => litPlates([p]))),
      )
    }
    // Legs: the glutes, the adductors front and back, the quads, the hamstrings, and the calves,
    // one plate a side in front and two heads behind.
    expect(litPlates(['Legs'])).toHaveLength(16)
  })
})

/** An invented week for the page: one folder of two foods, nothing ticked yet. */
function example(): Data {
  const d = data()
  d.foods = [
    food('e1', 'Item A (1 cup)', 'Example folder'),
    food('e2', 'Item B (2 tbsp)', 'Example folder'),
  ]
  d.folders = ['Example folder']
  d.pins = []
  return d
}

describe('the meal widget on the portal’s page (#470)', () => {
  // jsdom lays nothing out: this checks the two columns' rule and contents; the layout itself is
  // measured in a browser for the PR.
  it('shows the day’s list, the edit section and the plan in two columns, every folder open', async () => {
    show(example, true)
    expect(await screen.findByText('Item A')).toBeTruthy()
    // Both columns' headings, the rows with no fold opened, and the frame at the page's width.
    expect(screen.getByRole('heading', { name: 'Checklist' })).toBeTruthy()
    expect(shown()).toBe('Wed · Mar 4')
    expect(screen.getByRole('heading', { name: 'Edit the list' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Ask or change the plan' })).toBeTruthy()
    expect(screen.getByLabelText('Change the plan or ask')).toBeTruthy()
    // The edit section lists the plan a second time, so it waits behind its heading's button.
    expect(screen.queryByLabelText('New food')).toBeNull()
    expect(screen.getAllByText('Item A')).toHaveLength(1)
    const edit = screen.getByRole('button', { name: 'Edit the list' })
    expect(edit.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(edit)
    expect(edit.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByLabelText('New food')).toBeTruthy()
    expect(screen.getByText('Item A (1 cup)')).toBeTruthy()
    expect(screen.getByText('Item B')).toBeTruthy()
    expect(screen.getByText('2 tbsp')).toBeTruthy()
    expect(document.querySelector('[data-wb-page="wide"]')).not.toBeNull()
    // Two columns, 5 to 7, in inline styles: the page's policy refuses a <style> element.
    const grid = screen.getByTestId('meal-page')
    expect(grid.style.display).toBe('flex')
    expect([...grid.children].map((c) => (c as HTMLElement).style.flexGrow)).toEqual(['5', '7'])
    expect(grid.querySelector('style')).toBeNull()
    // No tabs on the page: the calendar and the plan's parts are open under their headings.
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(screen.getByRole('heading', { name: 'Calendar' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Plan file' })).toBeTruthy()
    expect(screen.getByRole('region', { name: 'History' })).toBeTruthy()
  })

  it('ticks a food through the same action as the ring, and the progress follows', async () => {
    let week = example()
    tickSaved = (input) => {
      const { day, id, done } = input as { day: string; id: string; done: boolean }
      week = structuredClone(week)
      for (const r of week.foods) {
        if (r.id !== id) continue
        for (const c of r.cells) if (c.day === day) c.done = done
      }
    }
    const mock = show(() => week, true)
    expect(
      (await screen.findByRole('meter', { name: '0 of 2 foods' })).getAttribute('aria-valuenow'),
    ).toBe('0')
    fireEvent.click(screen.getByRole('button', { name: 'Item A (1 cup) on Wed' }))
    await waitFor(() => {
      expect(
        screen.getByRole('meter', { name: '1 of 2 foods' }).getAttribute('aria-valuenow'),
      ).toBe('50')
    })
    expect(inputs(mock, 'meal.toggle')).toEqual([{ day: 'Wed', id: 'e1', done: true }])
    expect(
      within(screen.getByRole('region', { name: 'Example folder' })).getByText(reads('1 of 2')),
    ).toBeTruthy()
  })

  it('has every control of the ring body on the page', async () => {
    // The ring body's controls by their accessible names: the day bar and the Day tab's, then
    // each other tab's. Buttons by name (a switch by its own role); the fields by their labels.
    const ring: ['Calendar' | 'Plan' | null, (string | RegExp)[], string[]][] = [
      [
        null,
        [
          'Previous day',
          'Next day',
          'Tick all of Lunch box on Wed',
          /^Lunch box/,
          'Frobnut rice (1 cup) on Wed',
          'Push',
          'Pull',
          'Rest',
          '+ Add',
          'End Wed',
        ],
        ['Extra food eaten'],
      ],
      ['Calendar', [], []],
      [
        'Plan',
        [
          '+ Add food',
          'New folder',
          'Rename Lunch box',
          'Remove folder Spare folder',
          'New plan PDF',
          'Clear this week',
        ],
        ['Change the plan or ask', 'New food', 'New folder name', 'Plan PDF'],
      ],
    ]
    const present = (buttons: (string | RegExp)[], fields: string[]) => {
      for (const name of buttons) expect(screen.getByRole('button', { name })).toBeTruthy()
      for (const name of fields) expect(screen.getByLabelText(name)).toBeTruthy()
    }
    show()
    await screen.findByRole('region', { name: 'Lunch box' })
    for (const [t, buttons, fields] of ring) {
      if (t !== null) tab(t)
      present(buttons, fields)
      // On the Day tab the day bar's week (only there, #1504); on its tab, the calendar's grid.
      if (t === null)
        expect(strip().getByRole('button', { name: /^Show Wed 4 Mar: / })).toBeTruthy()
      else expect(screen.queryByRole('group', { name: 'The week' })).toBeNull()
      if (t === 'Calendar')
        expect(grid().getByRole('button', { name: /^Wed 4 Mar: / })).toBeTruthy()
      if (t === null) expect(screen.getByRole('switch', { name: 'Fail day' })).toBeTruthy()
    }
    cleanup()

    // The page: all of them at once, with only the edit section to open first.
    show(data, true)
    await screen.findByRole('region', { name: 'History' })
    fireEvent.click(screen.getByRole('button', { name: 'Edit the list' }))
    for (const [, buttons, fields] of ring) present(buttons, fields)
    expect(screen.getByRole('switch', { name: 'Fail day' })).toBeTruthy()
    expect(grid().getByRole('button', { name: /^Wed 4 Mar: / })).toBeTruthy()
    // The ones that appear on use: Ask and Change once there is text, Today off today.
    fireEvent.change(screen.getByLabelText('Change the plan or ask'), { target: { value: 'x' } })
    expect(screen.getByRole('button', { name: 'Ask' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Change' })).toBeTruthy()
    // A pressed calendar day shows on the left at once: the page has no tab to switch.
    fireEvent.click(grid().getByRole('button', { name: /^Mon 2 Mar: / }))
    expect(screen.getByRole('button', { name: 'Today' })).toBeTruthy()
    expect(shown()).toBe('Mon · Mar 2')
    expect(await screen.findByRole('meter', { name: '2 of 4 foods on Mon' })).toBeTruthy()
  })
})
