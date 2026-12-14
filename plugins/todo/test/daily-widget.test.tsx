// @vitest-environment jsdom
// Daily at the top of To-do's List view (#1474) against a mock core: its place under the add line
// and above today's list with its count, ticking and unticking, the fold once all are ticked,
// adding, renaming and removing an item. Synthetic data only.
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { board, type Board, type Task } from '../contract.ts'
import { daily, dailyRemove, dailySet, dailyTick, type DailyItem } from '../ui/daily.tsx'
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

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
})

/**
 * The widget on a mock core whose Daily list changes as the body ticks, adds, renames and
 * removes.
 */
function show(items: DailyItem[]) {
  let list = [...items]
  const core = new MockCore()
    .handle(board, () => boardOf())
    .handle(daily, () => ({
      day: DAY,
      items: list,
      done: list.filter((i) => i.done).length,
      total: list.length,
    }))
    .handle(dailyTick, ({ item: id, done }) => {
      list = list.map((i) => (i.id === id ? { ...i, done: done ?? true } : i))
      const it = list.find((i) => i.id === id) ?? item(id, 'Item')
      return { id, title: it.title, day: DAY, done: done ?? true }
    })
    .handle(dailySet, ({ item: id, title }) => {
      if (id === undefined) list = [...list, item(`n${String(list.length)}`, title)]
      else list = list.map((i) => (i.id === id ? { ...i, title } : i))
      return { id: id ?? 'new', title }
    })
    .handle(dailyRemove, ({ item: id }) => {
      list = list.filter((i) => i.id !== id)
      return { id, removed: true }
    })
  client = core.client({ plugin: 'todo' })
  render(createElement(CoreProvider, { client, children: createElement(Widget) }))
  const callsOf = (action: string) =>
    core.calls.filter((c) => c.action === action).map((c) => c.input)
  return { core, callsOf }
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
    // With no items only "+ Daily item" shows.
    const empty = await section()
    expect(within(empty).queryByRole('heading')).toBeNull()
    fireEvent.click(within(empty).getByRole('button', { name: '+ Daily item' }))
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
