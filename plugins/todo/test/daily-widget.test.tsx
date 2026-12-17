// @vitest-environment jsdom
// Daily at the top of To-do's List view (#1474) against a mock core: its place under the add line
// and above today's list with its count, ticking and unticking, the fold once all are ticked,
// adding, renaming and removing an item; and a row's red light (#1475): Set calls core's
// nudges.setLight with the item's id as the key, the chip comes from nudges.list (To-do's own
// nudge only), Change time, Back after, Remove light and Allow call their actions, and removing an
// item with a rule removes its goal first. Synthetic data only.
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockActionError, MockCore } from '@silas/sdk/testing'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { board, type Board, type Task } from '../contract.ts'
import { daily, dailyRemove, dailySet, dailyTick, type DailyItem } from '../contract.ts'
import Widget from '../ui/index.tsx'

const DAY = '2026-03-02'
const NOW = Date.parse('2026-03-02T14:20:00.000Z')
const iso = (ms: number) => new Date(ms).toISOString()

const TASK: Task = {
  id: 't1',
  title: 'Example task',
  areaId: null,
  roomId: null,
  minutes: null,
  note: '',
  repeatDays: null,
  repeatOn: null,
  choreId: 't1',
  day: DAY,
  carried: false,
  blockMinutes: 25,
  status: 'open',
  notNowToday: false,
  source: 'widget',
  createdAt: iso(NOW - 86_400_000),
  doneAt: null,
  droppedAt: null,
}

function boardOf(): z.input<typeof Board> {
  return {
    at: iso(NOW),
    day: DAY,
    areas: [],
    tasks: [TASK],
    rooms: [],
    running: null,
    next: ['t1'],
    today: { blocks: [], done: 0, focusMinutes: 0, closed: false, full: false },
    finding: null,
    counts: {
      backlog: 0,
      backlogDoneWeek: 0,
      todayDone: 0,
      todayPlanned: 1,
      oldestBacklogDays: null,
    },
    settings: {
      blockMinutes: 15,
      breakMinutes: 5,
      chime: false,
      dayCap: 8,
      roomQuietDays: 14,
      muted: [],
    },
  }
}

const item = (id: string, title: string, done = false): DailyItem => ({
  id,
  title,
  done,
  doneAt: done ? iso(NOW - 3_600_000) : null,
})

/** A lock rule as core's nudges.list answers it. */
const rule = (name: string, key: string | null, lights: string[], over: object = {}) => ({
  name,
  goal: 'Item A',
  time: '23:00',
  nextStart: iso(NOW + 3_600_000),
  on: true,
  key,
  lights,
  ...over,
})
const bulb = (id: string, label: string, kind = 'color') => ({
  id,
  label,
  room: null,
  kind,
  reachable: true,
  locked: false,
})
const LIGHTS = [
  bulb('1', 'Example Lamp'),
  bulb('2', 'Second Lamp'),
  bulb('3', 'Shelf Strip'),
  bulb('4', 'Plain Bulb', 'dimmable'),
]

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
})

/**
 * The widget on a mock core whose Daily list changes as the body ticks, adds, renames and
 * removes; core's nudges.* and the lights portal's list answered as routes, every call noted in
 * one order.
 */
function show(
  items: DailyItem[],
  opts: { rules?: object[]; lock?: object | null; refuse?: string } = {},
) {
  let list = [...items]
  let rules = opts.rules ?? []
  const order: string[] = []
  const core = new MockCore()
    .handle(board, () => boardOf())
    .handle(daily, () => ({
      day: DAY,
      items: list,
      done: list.filter((i) => i.done).length,
      total: list.length,
    }))
    .handle(dailyTick, ({ item: id, done }) => {
      list = list.map((i) => (i.id === id ? { ...i, done } : i))
      const it = list.find((i) => i.id === id) ?? item(id, 'Item')
      return { id, title: it.title, day: DAY, done }
    })
    .handle(dailySet, ({ item: id, title }) => {
      if (id === undefined) list = [...list, item(`n${String(list.length)}`, title)]
      else list = list.map((i) => (i.id === id ? { ...i, title } : i))
      return { id: id ?? 'new', title }
    })
    .handle(dailyRemove, ({ item: id }) => {
      order.push('todo.dailyRemove')
      list = list.filter((i) => i.id !== id)
      return { id, removed: true }
    })
  core.route('POST', '/v1/actions/nudges.list', () => ({
    output: { rules, lock: opts.lock ?? null },
  }))
  core.route('POST', '/v1/actions/hue.lights', () => ({ output: { choices: LIGHTS } }))
  for (const name of ['setLight', 'setTime', 'clearLight', 'setBack', 'allowLock', 'removeGoal']) {
    core.route('POST', `/v1/actions/nudges.${name}`, (body) => {
      order.push(`nudges.${name}`)
      if (name === 'setLight' && opts.refuse !== undefined) {
        throw new MockActionError('refused', opts.refuse, 409)
      }
      if (name === 'setLight') {
        const b = body as { key: string; light: string; time: string; title: string }
        rules = [...rules, rule('todo.daily', b.key, [b.light], { time: b.time, goal: b.title })]
      }
      if (name === 'removeGoal') rules = []
      return { output: {} }
    })
  }
  client = core.client({ plugin: 'todo' })
  render(createElement(CoreProvider, { client, children: createElement(Widget) }))
  /** The bodies core's own actions were called with, by name. */
  const sent = (name: string) =>
    core.requests.filter((r) => r.path === `/v1/actions/${name}`).map((r) => r.body)
  const callsOf = (action: string) =>
    core.calls.filter((c) => c.action === action).map((c) => c.input)
  return { core, order, sent, callsOf }
}

const section = () => screen.findByRole('region', { name: 'Daily' })
const heading = (s: HTMLElement) => within(s).getByRole('heading', { level: 2 }).textContent
const rowOf = (s: HTMLElement, id: string) => {
  const row = s.querySelector<HTMLElement>(`[data-daily-item="${id}"]`)
  if (row === null) throw new Error(`no row ${id}`)
  return row
}

describe('Daily at the top of the List view (#1474)', () => {
  it('sits under the add line and above today’s list with its count, only in the List view', async () => {
    show([item('a', 'Item A', true), item('b', 'Item B', true), item('c', 'Item C')])
    const daily = await section()
    await waitFor(() => {
      expect(heading(daily)).toBe('Daily2 of 3 done')
    })
    // Under the add line, above today's list.
    const add = screen.getByRole('form', { name: 'Add a task' })
    const today = screen.getByText('Example task')
    expect(add.compareDocumentPosition(daily) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(daily.compareDocumentPosition(today) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(
      [...daily.querySelectorAll('[data-daily-item]')].map((r) => r.textContent.slice(0, 6)),
    ).toEqual(['Item A', 'Item B', 'Item C'])
    // Rooms has no Daily.
    fireEvent.click(screen.getByRole('tab', { name: 'Rooms' }))
    expect(screen.queryByRole('region', { name: 'Daily' })).toBeNull()
  })

  it('ticks and unticks a row, and folds to one line once all are ticked, which opens on a click', async () => {
    const t = show([item('a', 'Item A', true), item('b', 'Item B', true), item('c', 'Item C')])
    const daily = await section()
    fireEvent.click(await within(daily).findByRole('checkbox', { name: 'Done: Item C' }))
    // All ticked: one line, "Daily · all 3 done", no rows.
    const folded = await screen.findByRole('button', { name: 'Daily · all 3 done' })
    expect(t.callsOf('todo.dailyTick')).toEqual([{ item: 'c', done: true }])
    expect(
      screen.getByRole('region', { name: 'Daily' }).querySelector('[data-daily-item]'),
    ).toBeNull()
    fireEvent.click(folded)
    const open = screen.getByRole('region', { name: 'Daily' })
    expect(heading(open)).toContain('3 of 3 done')
    fireEvent.click(within(open).getByRole('checkbox', { name: 'Done: Item A' }))
    await waitFor(() => {
      expect(heading(screen.getByRole('region', { name: 'Daily' }))).toBe('Daily2 of 3 done')
    })
    expect(t.callsOf('todo.dailyTick')).toEqual([
      { item: 'c', done: true },
      { item: 'a', done: false },
    ])
  })

  it('adds with + Daily item, renames in place, and removes after one question', async () => {
    const t = show([])
    // With no items, and no category, the two add buttons sit in the add line's row beside Photo
    // to list, not a row each under it (#1496); Daily shows nothing until its field opens.
    const addDaily = await screen.findByRole('button', { name: '+ Daily item' })
    const photo = screen.getByRole('button', { name: 'Photo to list' })
    expect(addDaily.parentElement).toBe(photo.parentElement)
    expect(screen.getByRole('button', { name: 'Add a category' }).parentElement).toBe(
      photo.parentElement,
    )
    expect(screen.queryByRole('region', { name: 'Daily' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Categories' })).toBeNull()
    fireEvent.click(addDaily)
    const empty = await section()
    expect(within(empty).queryByRole('heading')).toBeNull()
    const field = screen.getByRole('textbox', { name: 'New Daily item' })
    fireEvent.change(field, { target: { value: 'Item A' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    await waitFor(() => {
      expect(t.callsOf('todo.dailySet')).toEqual([{ title: 'Item A' }])
    })
    fireEvent.change(field, { target: { value: 'Item B' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    fireEvent.keyDown(field, { key: 'Escape' })
    await screen.findByRole('button', { name: '+ Daily item' })
    const daily = screen.getByRole('region', { name: 'Daily' })
    await within(daily).findByText('Item B')

    // Rename: in place, Enter saves.
    fireEvent.click(within(daily).getByRole('button', { name: 'More for Item A' }))
    fireEvent.click(within(daily).getByRole('button', { name: 'Rename' }))
    const name = within(daily).getByRole('textbox', { name: 'New name for Item A' })
    fireEvent.change(name, { target: { value: 'Item C' } })
    fireEvent.keyDown(name, { key: 'Enter' })
    await within(daily).findByText('Item C')

    // Remove asks once in the row; Keep it calls nothing.
    const row = rowOf(daily, 'n1')
    fireEvent.click(within(row).getByRole('button', { name: 'More for Item B' }))
    fireEvent.click(within(row).getByRole('button', { name: 'Remove' }))
    within(row).getByText('Remove it from Daily?')
    expect(t.callsOf('todo.dailyRemove')).toEqual([])
    fireEvent.click(within(row).getByRole('button', { name: 'Remove' }))
    await waitFor(() => {
      expect(within(daily).queryByText('Item B')).toBeNull()
    })
    expect(t.callsOf('todo.dailySet')).toEqual([
      { title: 'Item A' },
      { title: 'Item B' },
      { item: 'n0', title: 'Item C' },
    ])
    expect(t.callsOf('todo.dailyRemove')).toEqual([{ item: 'n1' }])
  })
})

describe("a Daily item's red light (#1475)", () => {
  it('sets one with nudges.setLight keyed by the item, then shows its chip; another portal’s rule never shows', async () => {
    const t = show([item('a', 'Item A'), item('b', 'Item B')], {
      rules: [
        // Another portal's goal with the same key, and an unkeyed rule: neither shows here.
        rule('example-portal.goal', 'a', ['3']),
        rule('weight.weighIn', null, ['2']),
      ],
      lock: { ready: false, why: 'ask' },
    })
    const daily = await section()
    const row = rowOf(daily, 'a')
    expect(row.querySelector('[data-light-chip]')).toBeNull()
    fireEvent.click(within(row).getByRole('button', { name: 'More for Item A' }))
    fireEvent.click(within(row).getByRole('button', { name: 'Red light' }))
    // Colour bulbs only; one another rule holds shows taken.
    const bulbs = await within(row).findByRole('group', { name: 'Bulb' })
    expect(
      within(bulbs)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Example Lamp', 'Second Lamp · taken', 'Shelf Strip · taken'])
    expect(within(bulbs).getByRole('button', { name: 'Second Lamp · taken' })).toHaveProperty(
      'disabled',
      true,
    )
    within(row).getByText(/lets the lights portal hold a light red without asking/)
    const set = within(row).getByRole('button', { name: 'Set' })
    expect(set).toHaveProperty('disabled', true)
    fireEvent.change(within(row).getByLabelText('Time for Item A'), { target: { value: '23:00' } })
    fireEvent.click(within(bulbs).getByRole('button', { name: 'Example Lamp' }))
    fireEvent.click(set)
    await waitFor(() => {
      expect(t.sent('nudges.setLight')).toEqual([
        { nudge: 'todo.daily', key: 'a', title: 'Item A', time: '23:00', light: '1' },
      ])
    })
    const chip = await within(row).findByRole('button', { name: 'Red light for Item A' })
    expect(chip.textContent).toBe('by 23:00 · Example Lamp')
    expect(rowOf(daily, 'b').querySelector('[data-light-chip]')).toBeNull()
  })

  it("shows core's line when it refuses Set", async () => {
    show([item('a', 'Item A')], { refuse: 'Example Lamp already has a rule.' })
    const row = rowOf(await section(), 'a')
    fireEvent.click(within(row).getByRole('button', { name: 'More for Item A' }))
    fireEvent.click(within(row).getByRole('button', { name: 'Red light' }))
    fireEvent.change(within(row).getByLabelText('Time for Item A'), { target: { value: '23:00' } })
    fireEvent.click(await within(row).findByRole('button', { name: 'Example Lamp' }))
    fireEvent.click(within(row).getByRole('button', { name: 'Set' }))
    expect((await within(row).findByRole('alert')).textContent).toBe(
      'Example Lamp already has a rule.',
    )
  })

  it('changes the time, the come-back time and removes the light by their actions, and Allow allows the lock', async () => {
    const t = show([item('a', 'Item A')], {
      rules: [rule('todo.daily', 'a', ['1'], { backAfter: {} })],
      lock: { ready: false, why: 'ask' },
    })
    const daily = await section()
    const row = rowOf(daily, 'a')
    fireEvent.click(await within(row).findByRole('button', { name: 'Red light for Item A' }))
    within(row).getByText('· back after 5 min')

    fireEvent.click(within(row).getByRole('button', { name: 'Change time for Item A' }))
    fireEvent.change(within(row).getByLabelText('New time for Item A'), {
      target: { value: '22:30' },
    })
    fireEvent.click(within(row).getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(t.sent('nudges.setTime')).toEqual([{ nudge: 'todo.daily', time: '22:30', key: 'a' }])
    })

    fireEvent.click(within(row).getByRole('button', { name: 'Back after, for Example Lamp' }))
    fireEvent.click(within(row).getByRole('button', { name: '15 min' }))
    await waitFor(() => {
      expect(t.sent('nudges.setBack')).toEqual([{ light: '1', minutes: 15 }])
    })

    fireEvent.click(within(row).getByRole('button', { name: 'Remove light Example Lamp' }))
    await waitFor(() => {
      expect(t.sent('nudges.clearLight')).toEqual([{ light: '1' }])
    })

    // The lock still asks first: the Allow line, and Allow calls nudges.allowLock.
    fireEvent.click(within(daily).getByRole('button', { name: 'Allow' }))
    await waitFor(() => {
      expect(t.sent('nudges.allowLock')).toEqual([{}])
    })
  })

  it('removes the goal before the item when an item with a rule is removed', async () => {
    const t = show([item('a', 'Item A')], { rules: [rule('todo.daily', 'a', ['1'])] })
    const row = rowOf(await section(), 'a')
    await within(row).findByRole('button', { name: 'Red light for Item A' })
    fireEvent.click(within(row).getByRole('button', { name: 'More for Item A' }))
    fireEvent.click(within(row).getByRole('button', { name: 'Remove' }))
    within(row).getByText(/Its red light goes too/)
    fireEvent.click(within(row).getByRole('button', { name: 'Remove' }))
    await waitFor(() => {
      expect(t.order).toEqual(['nudges.removeGoal', 'todo.dailyRemove'])
    })
    expect(t.sent('nudges.removeGoal')).toEqual([{ nudge: 'todo.daily', key: 'a' }])
  })

  it('says once that an untick never brings back a light that let go; Remove clears a goal it never read', async () => {
    const t = show([item('a', 'Item A', true), item('b', 'Item B')], {
      rules: [rule('todo.daily', 'a', ['1'])],
    })
    const daily = await section()
    await within(rowOf(daily, 'a')).findByRole('button', { name: 'Red light for Item A' })
    fireEvent.click(within(daily).getByRole('checkbox', { name: 'Done: Item A' }))
    await within(rowOf(daily, 'a')).findByText(/stays off until tomorrow/)
    // An item with no rule read: Remove still asks core to drop its goal, then removes it.
    const row = rowOf(daily, 'b')
    fireEvent.click(within(row).getByRole('button', { name: 'More for Item B' }))
    fireEvent.click(within(row).getByRole('button', { name: 'Remove' }))
    fireEvent.click(within(row).getByRole('button', { name: 'Remove' }))
    await waitFor(() => {
      expect(t.order).toEqual(['nudges.removeGoal', 'todo.dailyRemove'])
    })
    expect(t.sent('nudges.removeGoal')).toEqual([{ nudge: 'todo.daily', key: 'b' }])
  })

  it('renames the goal with the item, at its own time, so Red Light names it as it is now', async () => {
    const t = show([item('a', 'Item A')], { rules: [rule('todo.daily', 'a', ['1'])] })
    const daily = await section()
    await within(rowOf(daily, 'a')).findByRole('button', { name: 'Red light for Item A' })
    fireEvent.click(within(daily).getByRole('button', { name: 'More for Item A' }))
    fireEvent.click(within(daily).getByRole('button', { name: 'Rename' }))
    const name = within(daily).getByRole('textbox', { name: 'New name for Item A' })
    fireEvent.change(name, { target: { value: 'Item Z' } })
    fireEvent.keyDown(name, { key: 'Enter' })
    await waitFor(() => {
      expect(t.sent('nudges.setTime')).toEqual([
        { nudge: 'todo.daily', key: 'a', time: '23:00', title: 'Item Z' },
      ])
    })
    expect(t.callsOf('todo.dailySet')).toEqual([{ item: 'a', title: 'Item Z' }])
  })
})
