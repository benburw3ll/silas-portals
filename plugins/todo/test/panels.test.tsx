// @vitest-environment jsdom
// The To-do widget's panels: the areas' swatch picker, photo to list and the finding card (a
// finding that asks carries its control, #1095), against a mock core. Synthetic data only.
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  FINDING_KINDS,
  fromPhoto,
  roomPhoto,
  setArea,
  suggestion,
  suggestionAdd,
  suggestionEdit,
  update,
  type Area,
  type Finding,
  type FindingKind,
  type PhotoAdvice,
  type Room,
  type Task,
} from '../contract.ts'
import { AreasPanel } from '../ui/areas.tsx'
import { FINDING_BUTTON, FindingCard } from '../ui/patterns.tsx'
import { PhotoPanel } from '../ui/photo.tsx'

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
})

function show(mock: MockCore, ui: ReactElement) {
  client = mock.client({ plugin: 'todo' })
  return render(<CoreProvider client={client}>{ui}</CoreProvider>)
}

const AT = '2026-03-02T09:00:00.000Z'
const home: Area = { id: 'a1', name: 'Home', color: 'sage', sort: 0, minutes: null, open: 2 }

const task = (id: string, title: string, over: Partial<Task> = {}): Task => ({
  id,
  title,
  areaId: 'a1',
  roomId: null,
  minutes: null,
  note: '',
  repeatDays: null,
  day: '2026-03-02',
  carried: false,
  blockMinutes: 15,
  status: 'open',
  notNowToday: false,
  source: 'widget',
  createdAt: AT,
  doneAt: null,
  droppedAt: null,
  ...over,
})

describe('the areas panel', () => {
  it('sets an area colour from the inline swatch picker, by its key', async () => {
    const mock = new MockCore().handle(setArea, (input) => ({
      ...home,
      color: input.color ?? home.color,
    }))
    show(mock, <AreasPanel areas={[home]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Home colour: Sage' }))
    const group = screen.getByRole('radiogroup', { name: 'Colour for Home' })
    expect(screen.getByRole('radio', { name: 'Sage' }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(screen.getByRole('radio', { name: 'Jade' }))
    await waitFor(() => {
      expect(mock.calls).toContainEqual({
        action: 'todo.setArea',
        input: { area: 'a1', color: 'jade' },
      })
    })
    expect(group.isConnected).toBe(false)
  })
})

describe('photo to list', () => {
  const study: Room = {
    id: 'r1',
    name: 'Study',
    sort: 0,
    open: 0,
    doneLately: 0,
    lastDoneDay: null,
    quietDays: 0,
    quiet: false,
    photos: 1,
    lastPhotoDay: '2026-03-02',
  }
  // A 1×1 PNG: the kept photo the thumbnail reads.
  const PNG =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
  const advice = (over: Partial<PhotoAdvice> = {}): PhotoAdvice => ({
    id: 's1',
    at: AT,
    summary: 'A desk under a few piles of paper.',
    tips: ['Start with the pile nearest the chair.'],
    tasks: [
      { n: 1, title: 'Bin the junk mail', minutes: 5, areaId: 'a1' },
      { n: 2, title: 'Stack the books', minutes: 5, areaId: null },
      { n: 3, title: 'File the letters', minutes: 10, areaId: 'a1' },
    ],
    photoId: 'p1',
    roomId: 'r1',
    roomName: 'Study',
    addedAt: null,
    ...over,
  })
  const numbers = (container: HTMLElement) =>
    [...container.querySelectorAll('[data-n]')].map((li) => li.getAttribute('data-n'))

  it('sends the photo with its room, then shows the list it made and adds it by its id', async () => {
    let open: PhotoAdvice | null = null
    const mock = new MockCore()
      .handle(suggestion, () => ({ suggestion: open }))
      .handle(fromPhoto, () => {
        open = advice()
        return open
      })
      .handle(roomPhoto, () => ({ type: 'image/png', data: PNG }))
      .handle(suggestionAdd, () => {
        open = null
        return {
          added: [task('t1', 'Bin the junk mail', { source: 'photo', roomId: 'r1' })],
          already: [],
        }
      })
    const onDone = vi.fn()
    const { container } = show(mock, <PhotoPanel areas={[home]} rooms={[study]} onDone={onDone} />)
    await screen.findByRole('button', { name: 'Take or choose a photo' })
    // The old promise is gone: the photo is kept, with its room.
    expect(container.textContent).not.toMatch(/never kept/)
    expect(container.textContent).toContain('kept with its room until you delete it')
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')
    if (input === null) throw new Error('no file input')
    // A few PNG-signature bytes: jsdom has no canvas, so the original goes as it is.
    const photo = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])], 'desk.png', {
      type: 'image/png',
    })
    fireEvent.change(input, { target: { files: [photo] } })
    fireEvent.change(await screen.findByRole('combobox', { name: 'Which room is this?' }), {
      target: { value: 'r1' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Get tips and tasks' }))
    await screen.findByText('A desk under a few piles of paper.')
    expect(numbers(container)).toEqual(['1', '2', '3'])
    const sent = mock.calls.find((c) => c.action === 'todo.fromPhoto')?.input
    expect(sent).toMatchObject({ mediaType: 'image/png', image: 'iVBORwECAw==', room: 'r1' })
    fireEvent.click(screen.getByRole('button', { name: 'Add 3 tasks' }))
    await waitFor(() => {
      expect(onDone).toHaveBeenCalledOnce()
    })
    expect(mock.calls.find((c) => c.action === 'todo.suggestionAdd')?.input).toEqual({ id: 's1' })
    expect(mock.calls.some((c) => c.action === 'todo.addMany')).toBe(false)
  })

  it('shows an open list by its own numbers, drops one by its number and adds what is left', async () => {
    // Started in Telegram, where the second was dropped: the numbers keep their gap.
    let open = advice({
      tasks: [
        { n: 1, title: 'Bin the junk mail', minutes: 5, areaId: 'a1' },
        { n: 3, title: 'File the letters', minutes: 10, areaId: 'a1' },
        { n: 4, title: 'Wipe the desk', minutes: null, areaId: null },
      ],
    })
    const mock = new MockCore()
      .handle(suggestion, () => ({ suggestion: open }))
      .handle(roomPhoto, () => ({ type: 'image/png', data: PNG }))
      .handle(suggestionEdit, (input) => {
        open = { ...open, tasks: open.tasks.filter((t) => !(input.drop ?? []).includes(t.n)) }
        return open
      })
      .handle(suggestionAdd, () => ({ added: [], already: [] }))
    const { container } = show(mock, <PhotoPanel areas={[home]} rooms={[study]} onDone={vi.fn()} />)
    await screen.findByText('A desk under a few piles of paper.')
    expect(numbers(container)).toEqual(['1', '3', '4'])
    const thumb = await screen.findByRole('img', { name: 'The photo these came from' })
    expect(thumb.getAttribute('src')).toBe(`data:image/png;base64,${PNG}`)
    expect(
      screen.getByRole<HTMLSelectElement>('combobox', { name: 'Room for this photo' }).value,
    ).toBe('r1')

    fireEvent.click(screen.getByRole('button', { name: 'Drop task 3' }))
    await waitFor(() => {
      expect(numbers(container)).toEqual(['1', '4'])
    })
    expect(mock.calls.find((c) => c.action === 'todo.suggestionEdit')?.input).toEqual({
      id: 's1',
      drop: [3],
    })
    fireEvent.click(screen.getByRole('button', { name: 'Add 2 tasks' }))
    await waitFor(() => {
      expect(mock.calls.find((c) => c.action === 'todo.suggestionAdd')?.input).toEqual({ id: 's1' })
    })
    expect(mock.calls.some((c) => c.action === 'todo.addMany')).toBe(false)
  })
})

describe('the finding card', () => {
  const loose = task('t1', 'Example task', { areaId: null })
  const finding = (kind: FindingKind, over: Partial<Finding> = {}): Finding => ({
    kind,
    text: 'One example task has no category.',
    areaId: null,
    taskId: 't1',
    value: 7,
    ...over,
  })

  it('names the task with no category, and its pick gives it one', async () => {
    const mock = new MockCore().handle(update, (input) => ({
      ...loose,
      areaId: input.area ?? null,
    }))
    const { container } = show(
      mock,
      <FindingCard finding={finding('loose')} areas={[home]} tasks={[loose]} day="2026-03-02" />,
    )
    expect(container.querySelector('[data-finding-task="t1"]')?.textContent).toBe('Example task')
    fireEvent.change(screen.getByRole('combobox', { name: 'Give it a category' }), {
      target: { value: 'a1' },
    })
    await screen.findByText('"Example task" is in Home now.')
    expect(mock.calls).toContainEqual({ action: 'todo.update', input: { id: 't1', area: 'a1' } })
  })

  it('gives every kind that asks its control, and the rest only Not useful', () => {
    // One task with no category (the "no category" finding's), one in Home (a quiet area's).
    const tasks = [loose, task('t2', 'Second example')]
    const asking = FINDING_KINDS.filter((k) => FINDING_BUTTON[k] !== null)
    expect(asking).toEqual(['drift', 'repeats', 'quiet', 'choppy', 'loose'])
    for (const kind of FINDING_KINDS) {
      const f = finding(kind, { areaId: kind === 'loose' ? null : 'a1' })
      const { unmount } = show(
        new MockCore(),
        <FindingCard finding={f} areas={[home]} tasks={tasks} day="2026-03-02" />,
      )
      const words = FINDING_BUTTON[kind]?.(f) ?? null
      const names = [...screen.queryAllByRole('button'), ...screen.queryAllByRole('combobox')].map(
        (el) => el.getAttribute('aria-label') ?? el.textContent,
      )
      if (words === null) expect(names, kind).toEqual(['Not useful'])
      else expect(names, kind).toContain(words)
      expect(names, kind).toContain('Not useful')
      unmount()
      client?.close()
    }
  })
})
