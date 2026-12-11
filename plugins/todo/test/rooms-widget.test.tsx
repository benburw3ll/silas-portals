// @vitest-environment jsdom
// The body's Rooms view against a mock core (#1097): the set-up step with no rooms, then every
// open task grouped by room in the rooms' order with "No room" last, a quiet room's plain line,
// and a row's Room select; a room's kept photos with their dates (ADR-0057). Then a photo's loose
// list in the List view: nothing is a task until a row is placed or dragged onto today, a day, the
// Backlog or a room, and Discard adds nothing. A made-up house only.
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import {
  add,
  board,
  days,
  fromPhoto,
  history,
  placeRoomPhoto,
  removeRoomPhoto,
  roomPhoto,
  roomPhotos,
  setRooms,
  suggestion,
  suggestionAdd,
  suggestionEdit,
  update,
  updated,
  type Board,
  type PhotoAdvice,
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
    repeatOn: null,
    choreId: id,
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
    .handle(suggestion, () => ({ suggestion: null }))
    .handle(add, (input) => ({
      ...task('t9', input.title, { roomId: 'room-hall' }),
      already: false,
    }))
    .handle(update, ({ id }) => ({ ...task(id, 'Example task'), roomId: 'room-hall' }))
  client = core.client({ plugin: 'todo' })
  render(createElement(CoreProvider, { client, children: createElement(Widget) }))
  return core
}

/** The Rooms view, from its tab in the header, once the board is read. */
const openRooms = async () => {
  fireEvent.click(await screen.findByRole('tab', { name: 'Rooms' }))
  const view = screen.getByRole('tabpanel', { name: 'Rooms' })
  await within(view).findByRole('textbox', { name: 'New room name' })
  return view
}

const callsOf = (core: MockCore, action: string) =>
  core.calls.filter((c) => c.action === action).map((c) => c.input)

describe('the Rooms view', () => {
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

  it('adds a room from one field, at the end of the list, with no text box of rooms (#1314)', async () => {
    const empty = show({ rooms: [] })
    const fold = await openRooms()
    expect(within(fold).queryByRole('heading', { level: 3 })).toBeNull()
    expect(within(fold).queryByRole('textbox', { name: 'Rooms, one per line' })).toBeNull()
    // A photo is no room's: Photo to list is the List view's, not this one's.
    expect(within(fold).queryByRole('button', { name: 'Photo to list' })).toBeNull()
    const field = within(fold).getByRole('textbox', { name: 'New room name' })
    fireEvent.change(field, { target: { value: '  Example   Hall ' } })
    fireEvent.submit(field)
    await waitFor(() => {
      expect(callsOf(empty, 'todo.setRooms')).toEqual([{ rooms: ['Example Hall'] }])
    })
    cleanup()
    // Beside the rooms there are: the new one goes last, in the owner's order.
    const core = show()
    const again = within(await openRooms()).getByRole('textbox', { name: 'New room name' })
    fireEvent.change(again, { target: { value: 'Example Shed' } })
    fireEvent.submit(again)
    await waitFor(() => {
      expect(callsOf(core, 'todo.setRooms')).toEqual([
        { rooms: ['Example Room', 'Example Hall', 'Example Shed'] },
      ])
    })
  })

  it('gives a task a room in one press: a new one added there, or a tick on one in no room (#1314)', async () => {
    const core = show()
    const fold = await openRooms()
    const hall = within(within(fold).getByRole('region', { name: 'Example Hall' }))
    fireEvent.click(hall.getByRole('button', { name: 'Add a task in Example Hall' }))
    const field = hall.getByRole('textbox', { name: 'New task in Example Hall' })
    fireEvent.change(field, { target: { value: 'New example 10m' } })
    fireEvent.submit(field)
    await waitFor(() => {
      expect(callsOf(core, 'todo.add')).toEqual([
        { title: 'New example', minutes: 10, room: 'room-hall' },
      ])
    })
    fireEvent.click(hall.getByRole('button', { name: 'Put tasks in Example Hall' }))
    // Only the open tasks in no room are offered.
    expect(hall.getAllByRole('checkbox', { name: /^Put / })).toHaveLength(1)
    fireEvent.click(hall.getByRole('checkbox', { name: 'Put Loose example in Example Hall' }))
    await waitFor(() => {
      expect(callsOf(core, 'todo.update')).toEqual([{ id: 't4', room: 'room-hall' }])
    })
  })

  it('is a view of its own: the List view has no rooms fold, a room no photo, and Remove asks once', async () => {
    const core = show()
    // The List view first: its folds hold no rooms, and Photo to list sits beside Add.
    await screen.findByText('Loose example')
    expect(screen.getByRole('tab', { name: 'List' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.queryByRole('region', { name: 'Rooms and photos' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Example Hall' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Photo to list' })).toBeTruthy()
    const fold = await openRooms()
    const hall = within(within(fold).getByRole('region', { name: 'Example Hall' }))
    expect(hall.queryByRole('button', { name: /Photo to list/ })).toBeNull()

    fireEvent.click(hall.getByRole('button', { name: 'Remove Example Hall' }))
    expect(
      hall.getByText(/^Remove Example Hall\? Its tasks and photos stay, in no room\.$/),
    ).toBeTruthy()
    expect(callsOf(core, 'todo.setRooms')).toEqual([])
    fireEvent.click(hall.getByRole('button', { name: 'Remove' }))
    await waitFor(() => {
      expect(callsOf(core, 'todo.setRooms')).toEqual([{ rooms: ['Example Room'] }])
    })
  })
})

describe("a photo's loose list", () => {
  const LIST: PhotoAdvice = {
    id: 's1',
    at: iso(NOW),
    summary: 'A desk under a few piles of paper.',
    tips: ['Start with the pile nearest the chair.'],
    tasks: [
      { n: 1, title: 'Bin the junk mail', minutes: 5, areaId: 'area-a' },
      { n: 2, title: 'Stack the books', minutes: 10, areaId: null },
      { n: 3, title: 'File the letters', minutes: null, areaId: null },
    ],
    photoId: null,
    roomId: null,
    roomName: null,
    addedAt: null,
  }
  const MOUSE = { clientX: 80, clientY: 80, pointerType: 'mouse' }
  const press = (on: Element) => {
    fireEvent.pointerDown(on, { button: 0, clientX: 10, clientY: 10, pointerType: 'mouse' })
  }

  /** The body on a mock core that keeps one photo's list, as core does: none until one is sent. */
  function withList(start: PhotoAdvice | null) {
    let open = start
    return show()
      .handle(suggestion, () => ({ suggestion: open }))
      .handle(fromPhoto, () => {
        open = LIST
        return LIST
      })
      .handle(suggestionAdd, ({ only }) => {
        const tasks = open?.tasks ?? []
        const placed = tasks.filter((t) => only === undefined || only.includes(t.n))
        const rest = tasks.filter((t) => !placed.includes(t))
        open = open === null || rest.length === 0 ? null : { ...open, tasks: rest }
        return {
          added: placed.map((t) => task(`p${String(t.n)}`, t.title, { source: 'photo' })),
          already: [],
        }
      })
      .handle(suggestionEdit, ({ drop, discard }) => {
        const left = {
          ...LIST,
          ...open,
          tasks: (open?.tasks ?? []).filter((t) => !(drop ?? []).includes(t.n)),
        }
        open = discard === true ? null : left
        return left
      })
  }
  const rowsOf = (loose: HTMLElement) =>
    [...loose.querySelectorAll('[data-n]')].map((li) => li.getAttribute('data-n'))

  it('makes no task of a photo until a row is placed or dragged: onto today, then a room', async () => {
    const core = withList(null)
    await screen.findByText('Loose example')
    fireEvent.click(screen.getByRole('button', { name: 'Photo to list' }))
    const step = await screen.findByRole('region', { name: 'Photo to list' })
    const input = step.querySelector<HTMLInputElement>('input[type="file"]')
    if (input === null) throw new Error('no file input')
    const photo = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])], 'example.png', {
      type: 'image/png',
    })
    fireEvent.change(input, { target: { files: [photo] } })
    fireEvent.click(await within(step).findByRole('button', { name: 'Get tips and tasks' }))
    // The list waits loose at the top, tied to no room; the step is done; nothing is a task.
    const loose = await screen.findByRole('region', { name: 'From your photo' })
    await waitFor(() => {
      expect(rowsOf(loose)).toEqual(['1', '2', '3'])
    })
    expect(screen.queryByRole('region', { name: 'Photo to list' })).toBeNull()
    expect(callsOf(core, 'todo.fromPhoto')[0]).not.toHaveProperty('room')
    const adds = () =>
      core.calls.filter((c) =>
        ['todo.add', 'todo.addMany', 'todo.suggestionAdd'].includes(c.action),
      )
    expect(adds()).toEqual([])

    // Placed from its ⋯ without a drag: Today. It leaves the list.
    fireEvent.click(within(loose).getByRole('button', { name: 'Place Bin the junk mail' }))
    const places = within(within(loose).getByRole('group', { name: 'Place Bin the junk mail' }))
    expect(places.getByRole('button', { name: 'Example Hall' })).toBeTruthy()
    fireEvent.click(places.getByRole('button', { name: 'Today' }))
    await waitFor(() => {
      expect(rowsOf(loose)).toEqual(['2', '3'])
    })

    // Dragged onto today's list.
    const today = document.querySelector('[data-day]')
    if (today === null) throw new Error('no day')
    press(within(loose).getByText('Stack the books'))
    fireEvent.pointerMove(today, MOUSE)
    fireEvent.pointerUp(today, MOUSE)
    await waitFor(() => {
      expect(rowsOf(loose)).toEqual(['3'])
    })

    // Held, the rooms' chips take the buttons' place; let go on one: that room's Backlog.
    press(within(loose).getByText('File the letters'))
    fireEvent.pointerMove(today, MOUSE)
    const chip = loose.querySelector('[data-room-chip="room-hall"]')
    if (chip === null) throw new Error('no room chip')
    expect(within(loose).queryByRole('button', { name: 'Add all to today' })).toBeNull()
    fireEvent.pointerMove(chip, MOUSE)
    fireEvent.pointerUp(chip, MOUSE)
    await waitFor(() => {
      expect(callsOf(core, 'todo.suggestionAdd')).toEqual([
        { id: 's1', only: [1] },
        { id: 's1', only: [2], day: DAY },
        { id: 's1', only: [3], day: null, room: 'room-hall' },
      ])
    })
    // Its last row placed, the list is gone.
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'From your photo' })).toBeNull()
    })
  })

  it('holds the buttons while a dropped row is being placed, so nothing is added twice', async () => {
    let answer: () => void = () => undefined
    const core = withList(LIST).handle(
      suggestionAdd,
      () =>
        new Promise<z.input<typeof suggestionAdd.output>>((resolve) => {
          answer = () => {
            resolve({ added: [task('p1', 'Bin the junk mail', { source: 'photo' })], already: [] })
          }
        }),
    )
    const loose = await screen.findByRole('region', { name: 'From your photo' })
    const today = document.querySelector('[data-day]')
    if (today === null) throw new Error('no day')
    press(within(loose).getByText('Bin the junk mail'))
    fireEvent.pointerMove(today, MOUSE)
    fireEvent.pointerUp(today, MOUSE)
    // In flight: Add all waits, and a second drop sends nothing.
    const all = within(loose).getByRole('button', { name: 'Add all to today' })
    await waitFor(() => {
      expect(all.hasAttribute('disabled')).toBe(true)
    })
    press(within(loose).getByText('Stack the books'))
    fireEvent.pointerMove(today, MOUSE)
    fireEvent.pointerUp(today, MOUSE)
    expect(callsOf(core, 'todo.suggestionAdd')).toEqual([{ id: 's1', only: [1], day: DAY }])
    answer()
    await waitFor(() => {
      expect(all.hasAttribute('disabled')).toBe(false)
    })
  })

  it('names the rows an open task already has, dropped or pressed, once the list closes too (WG-13)', async () => {
    let open: PhotoAdvice | null = LIST
    const core = withList(LIST)
      .handle(suggestion, () => ({ suggestion: open }))
      .handle(suggestionAdd, ({ only }) => {
        const tasks = open?.tasks ?? []
        const placed = tasks.filter((t) => only === undefined || only.includes(t.n))
        const rest = tasks.filter((t) => !placed.includes(t))
        open = open === null || rest.length === 0 ? null : { ...open, tasks: rest }
        // Every row's title is an open task's already: nothing is added, nothing moves.
        return { added: [], already: placed.map((t) => task(`o${String(t.n)}`, t.title)) }
      })
    const loose = await screen.findByRole('region', { name: 'From your photo' })
    const today = document.querySelector('[data-day]')
    if (today === null) throw new Error('no day')
    press(within(loose).getByText('Bin the junk mail'))
    fireEvent.pointerMove(today, MOUSE)
    fireEvent.pointerUp(today, MOUSE)
    expect(
      await within(loose).findByText(
        '"Bin the junk mail" is already on the list; it stays where it is.',
      ),
    ).toBeTruthy()
    fireEvent.click(within(loose).getByRole('button', { name: 'Add all to today' }))
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'From your photo' })).toBeNull()
    })
    const line =
      '"Stack the books" and "File the letters" are already on the list; they stay where they are.'
    expect(screen.getByText(line)).toBeTruthy()

    // The next photo's list shows without the last list's line.
    open = { ...LIST, id: 's2' }
    core.emit(updated, { at: iso(NOW) })
    await screen.findByRole('region', { name: 'From your photo' })
    expect(screen.queryByText(line)).toBeNull()
  })

  it('takes a row off with ×, and Discard the rest puts the list away adding nothing', async () => {
    const core = withList(LIST)
    const loose = await screen.findByRole('region', { name: 'From your photo' })
    // The tips are folded under one line.
    expect(within(loose).queryByText('Start with the pile nearest the chair.')).toBeNull()
    fireEvent.click(within(loose).getByRole('button', { name: 'A tip' }))
    expect(within(loose).getByText('Start with the pile nearest the chair.')).toBeTruthy()

    fireEvent.click(
      within(loose).getByRole('button', { name: 'Take Stack the books off the list' }),
    )
    await waitFor(() => {
      expect(rowsOf(loose)).toEqual(['1', '3'])
    })
    fireEvent.click(within(loose).getByRole('button', { name: 'Discard the rest' }))
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'From your photo' })).toBeNull()
    })
    expect(callsOf(core, 'todo.suggestionEdit')).toEqual([
      { id: 's1', drop: [2] },
      { id: 's1', discard: true },
    ])
    expect(callsOf(core, 'todo.suggestionAdd')).toEqual([])
  })
})
