// @vitest-environment jsdom
// The body's Rooms fold against a mock core (#1097): the set-up step with no rooms, then every
// open task grouped by room in the rooms' order with "No room" last, a quiet room's plain line,
// and a row's Room select; a room's kept photos with their dates (ADR-0057). A made-up house only.
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import {
  board,
  days,
  history,
  placeRoomPhoto,
  removeRoomPhoto,
  roomPhoto,
  roomPhotos,
  setRooms,
  update,
  type Board,
  type RoomPhoto,
  type Task,
} from '../contract.ts'
import Widget from '../ui/index.tsx'
import { dateWords } from '../ui/time.ts'

const DAY = '2026-03-02'
const NOW = Date.parse('2026-03-02T14:20:00.000Z')
const iso = (ms: number) => new Date(ms).toISOString()

function task(id: string, title: string, over: Partial<Task> = {}): Task {
  return {
    id,
    title,
    areaId: 'area-a',
    roomId: null,
    minutes: null,
    note: '',
    repeatDays: null,
    day: DAY,
    carried: false,
    blockMinutes: 15,
    status: 'open',
    notNowToday: false,
    source: 'widget',
    createdAt: iso(NOW - 86_400_000),
    doneAt: null,
    droppedAt: null,
    ...over,
  }
}

const room = (id: string, name: string, sort: number, over: object = {}) => ({
  id,
  name,
  sort,
  open: 0,
  doneLately: 0,
  lastDoneDay: null,
  quietDays: 2,
  quiet: false,
  photos: 0,
  lastPhotoDay: null,
  ...over,
})

// Given out of order: the body follows each room's sort.
const ROOMS = [
  room('room-hall', 'Example Hall', 1, { open: 1 }),
  room('room-main', 'Example Room', 0, { open: 2, quiet: true, quietDays: 16 }),
]
const TASKS: Task[] = [
  task('t1', 'Example task', { roomId: 'room-main' }),
  task('t2', 'Second example', { roomId: 'room-hall' }),
  task('t3', 'Backlog example', { roomId: 'room-main', day: null }),
  task('t4', 'Loose example'),
  task('t5', 'Ticked example', {
    roomId: 'room-main',
    status: 'done',
    doneAt: iso(NOW - 3_600_000),
  }),
]

function boardOf(over: Partial<z.input<typeof Board>> = {}): z.input<typeof Board> {
  return {
    at: iso(NOW),
    day: DAY,
    areas: [{ id: 'area-a', name: 'Example Area', color: 'jade', sort: 0, minutes: null, open: 4 }],
    tasks: TASKS,
    rooms: ROOMS,
    running: null,
    next: ['t1'],
    today: { blocks: [], done: 1, focusMinutes: 0, closed: false, full: false },
    finding: null,
    counts: {
      backlog: 0,
      backlogDoneWeek: 0,
      todayDone: 1,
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
    ...over,
  }
}

let client: CoreClient | undefined
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  Element.prototype.scrollIntoView = vi.fn()
})
afterEach(() => {
  cleanup()
  client?.close()
  vi.useRealTimers()
})

function show(over: Partial<z.input<typeof Board>> = {}) {
  const core = new MockCore()
    .handle(board, () => boardOf(over))
    .handle(history, () => ({
      at: iso(NOW),
      day: DAY,
      totals: { open: 4, doneToday: 1, doneWeek: 1, doneAll: 1, droppedAll: 0 },
      byArea: [],
      tasks: [],
    }))
    .handle(days, () => ({ today: DAY, days: [{ day: DAY, tasks: [] }], backlog: [] }))
    .handle(setRooms, () => ({ rooms: [] }))
    .handle(update, ({ id }) => ({ ...task(id, 'Example task'), roomId: 'room-hall' }))
  client = core.client({ plugin: 'todo' })
  render(createElement(CoreProvider, { client, children: createElement(Widget) }))
  return core
}

const openRooms = async () => {
  fireEvent.click(await screen.findByRole('button', { name: /^Rooms/ }))
  return screen.getByRole('region', { name: 'Rooms' })
}

describe('the Rooms fold', () => {
  it("groups every open task by room in the rooms' order, No room last, with a quiet room's plain line", async () => {
    const core = show()
    const fold = await openRooms()
    const groups = within(fold).getAllByRole('heading', { level: 3 })
    expect(groups.map((h) => h.textContent)).toEqual(['Example Room2', 'Example Hall1', 'No room1'])
    const rowsOf = (name: string) =>
      within(within(fold).getByRole('region', { name }))
        .getAllByRole('listitem')
        .map((li) => li.getAttribute('data-task'))
    expect(rowsOf('Example Room')).toEqual(['t1', 't3'])
    expect(rowsOf('Example Hall')).toEqual(['t2'])
    // "No room" is the rest of the list, shown above already: its count, its rows one press away.
    const loose = within(fold).getByRole('region', { name: 'No room' })
    expect(within(loose).queryAllByRole('listitem')).toHaveLength(0)
    fireEvent.click(within(loose).getByRole('button', { name: 'Show the tasks in no room' }))
    expect(rowsOf('No room')).toEqual(['t4'])
    fireEvent.click(within(loose).getByRole('button', { name: 'Hide the tasks in no room' }))
    expect(within(loose).queryAllByRole('listitem')).toHaveLength(0)
    fireEvent.click(within(loose).getByRole('button', { name: 'Show the tasks in no room' }))
    // A room mixes days: a row not on today says where it is; today's rows say nothing.
    expect(
      within(fold)
        .getAllByText(/^(Backlog|Tomorrow)$/)
        .map((w) => w.closest('[data-task]')?.getAttribute('data-task')),
    ).toEqual(['t3'])
    // Quiet is one plain, muted line, on the quiet room only.
    expect(
      within(fold)
        .getAllByText(/Nothing done in/)
        .map((p) => p.textContent),
    ).toEqual(['Nothing done in 16 days'])

    // A row's moves give it a room; "No room" would send null.
    const hall = within(fold).getByRole('region', { name: 'Example Hall' })
    fireEvent.click(within(hall).getByRole('button', { name: 'More for Second example' }))
    fireEvent.change(within(hall).getByRole('combobox', { name: 'Room for Second example' }), {
      target: { value: 'room-main' },
    })
    await waitFor(() => {
      expect(core.calls.filter((c) => c.action === 'todo.update').map((c) => c.input)).toEqual([
        { id: 't2', room: 'room-main' },
      ])
    })
  })

  it("shows a room's photos with their dates, reads each picture only when shown, and moves or deletes one", async () => {
    // A 1×1 PNG stands in for every kept photo.
    const PNG =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
    const photo = (id: string, roomId: string | null, day: string, summary: string): RoomPhoto => ({
      id,
      roomId,
      at: `${day}T10:00:00.000Z`,
      day,
      width: 1,
      height: 1,
      summary,
    })
    const STUDY = [
      photo('ph1', 'room-study', '2026-02-27', 'A desk under two piles of paper.'),
      photo('ph2', 'room-study', '2026-01-20', 'A clear desk.'),
    ]
    const LOOSE = [photo('ph3', null, '2026-03-01', 'A shelf of boxes.')]
    const core = show({
      rooms: [
        room('room-study', 'Study', 0, { photos: 2, lastPhotoDay: '2026-02-27' }),
        room('room-hall', 'Example Hall', 1, { open: 1 }),
      ],
    })
      .handle(roomPhotos, ({ room: r }) =>
        r === null
          ? { photos: LOOSE, total: 1 }
          : r === 'room-study'
            ? { photos: STUDY, total: 2 }
            : { photos: [], total: 0 },
      )
      .handle(roomPhoto, () => ({ type: 'image/png', data: PNG }))
      .handle(placeRoomPhoto, ({ id, room: r }) => ({
        ...photo(id, r, '2026-02-27', ''),
        roomId: r,
      }))
      .handle(removeRoomPhoto, () => ({ removed: true }))
    const callsOf = (action: string) =>
      core.calls.filter((c) => c.action === action).map((c) => c.input)

    const fold = await openRooms()
    const study = within(fold).getByRole('region', { name: 'Study' })
    // The room says how many and when the last was taken; the hall has none and says nothing.
    expect(study.querySelector('[data-photos]')?.textContent).toBe(
      '2 photos · last taken 3 days ago',
    )
    expect(
      within(fold).getByRole('region', { name: 'Example Hall' }).querySelector('[data-photos]'),
    ).toBeNull()
    // The photos in no room get their own group, folded; nothing is read of any picture yet.
    const loose = await within(fold).findByRole('region', { name: 'Photos in no room' })
    expect(callsOf('todo.roomPhoto')).toEqual([])

    fireEvent.click(within(study).getByRole('button', { name: 'Show the photos of Study' }))
    await waitFor(() => {
      expect(study.querySelectorAll('img')).toHaveLength(2)
    })
    expect(callsOf('todo.roomPhotos')).toContainEqual({ room: 'room-study', limit: 12, offset: 0 })
    // Newest first, each with its date and its line; the pictures read are this room's only.
    const rows = [...study.querySelectorAll('[data-photo]')]
    expect(rows.map((li) => li.getAttribute('data-photo'))).toEqual(['ph1', 'ph2'])
    expect(rows.map((li) => li.querySelector('[data-photo-day]')?.textContent)).toEqual([
      '3 days ago',
      dateWords('2026-01-20'),
    ])
    expect(rows.map((li) => li.textContent)).toEqual([
      expect.stringContaining('A desk under two piles of paper.'),
      expect.stringContaining('A clear desk.'),
    ])
    expect(study.querySelector('img')?.getAttribute('src')).toBe(`data:image/png;base64,${PNG}`)
    expect(new Set(callsOf('todo.roomPhoto'))).toEqual(new Set([{ id: 'ph1' }, { id: 'ph2' }]))

    // Move one to another room, then delete it for good after the confirm.
    fireEvent.change(
      within(study).getByRole('combobox', { name: 'Room for the photo from 3 days ago' }),
      { target: { value: 'room-hall' } },
    )
    await waitFor(() => {
      expect(callsOf('todo.placeRoomPhoto')).toEqual([{ id: 'ph1', room: 'room-hall' }])
    })
    fireEvent.click(within(study).getByRole('button', { name: 'Delete the photo from 3 days ago' }))
    expect(within(study).getByText('Delete this photo for good?')).toBeTruthy()
    fireEvent.click(within(study).getByRole('button', { name: 'Yes, delete it' }))
    await waitFor(() => {
      expect(callsOf('todo.removeRoomPhoto')).toEqual([{ id: 'ph1' }])
    })

    // The photo in no room shows once its group is opened.
    fireEvent.click(within(loose).getByRole('button', { name: 'Show the photos in no room' }))
    await waitFor(() => {
      expect(loose.querySelector('[data-photo="ph3"] [data-photo-day]')?.textContent).toBe(
        'Yesterday',
      )
    })
  })

  it('pages a room past its first photos by offset, the new rows after the old', async () => {
    const PHOTOS: RoomPhoto[] = Array.from({ length: 14 }, (_, i) => ({
      id: `ph${String(i + 1)}`,
      roomId: 'room-study',
      at: '2026-02-20T10:00:00.000Z',
      day: '2026-02-20',
      width: 1,
      height: 1,
      summary: '',
    }))
    const core = show({
      rooms: [room('room-study', 'Study', 0, { photos: 14, lastPhotoDay: '2026-02-20' })],
    }).handle(roomPhotos, ({ limit, offset }) => ({
      photos: PHOTOS.slice(offset, offset + limit),
      total: PHOTOS.length,
    }))
    const fold = await openRooms()
    const study = within(fold).getByRole('region', { name: 'Study' })
    fireEvent.click(within(study).getByRole('button', { name: 'Show the photos of Study' }))
    const ids = () =>
      [...study.querySelectorAll('[data-photo]')].map((li) => li.getAttribute('data-photo'))
    await waitFor(() => {
      expect(ids()).toHaveLength(12)
    })
    fireEvent.click(within(study).getByRole('button', { name: 'Show more' }))
    await waitFor(() => {
      expect(ids()).toEqual(PHOTOS.map((p) => p.id))
    })
    expect(
      core.calls.filter((c) => c.action === 'todo.roomPhotos').map((c) => c.input),
    ).toContainEqual({ room: 'room-study', limit: 12, offset: 12 })
    expect(within(study).queryByRole('button', { name: 'Show more' })).toBeNull()
  })

  it('sets the rooms up once from a list typed one per line', async () => {
    const core = show({ rooms: [] })
    const fold = await openRooms()
    expect(within(fold).queryByRole('heading', { level: 3 })).toBeNull()
    fireEvent.change(within(fold).getByRole('textbox', { name: 'Rooms, one per line' }), {
      target: { value: 'Example Room\n  Example   Hall \n\n' },
    })
    fireEvent.click(within(fold).getByRole('button', { name: 'Save rooms' }))
    await waitFor(() => {
      expect(core.calls.filter((c) => c.action === 'todo.setRooms').map((c) => c.input)).toEqual([
        { rooms: ['Example Room', 'Example Hall'] },
      ])
    })
  })
})
