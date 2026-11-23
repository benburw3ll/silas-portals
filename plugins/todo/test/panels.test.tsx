// @vitest-environment jsdom
// The To-do widget's panels: the areas' swatch picker and photo to list, against a mock core.
// Synthetic data only.
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { addMany, fromPhoto, setArea, type Area, type PhotoAdvice, type Task } from '../contract.ts'
import { AreasPanel } from '../ui/areas.tsx'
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
  it('ticks the first three tasks and adds the ticked ones with the suggestion id', async () => {
    const advice: PhotoAdvice = {
      id: 's1',
      at: AT,
      summary: 'A desk under a few piles of paper.',
      tips: ['Start with the pile nearest the chair.'],
      tasks: [
        { title: 'Bin the junk mail', minutes: 5, areaId: 'a1' },
        { title: 'Stack the books', minutes: 5, areaId: null },
        { title: 'File the letters', minutes: 10, areaId: 'a1' },
        { title: 'Wipe the desk', minutes: null, areaId: null },
      ],
    }
    const mock = new MockCore()
      .handle(addMany, (input) => ({
        added: input.tasks.map((t, i) => task(`t${String(i)}`, t.title, { source: 'photo' })),
        already: [],
      }))
      .handle(fromPhoto, () => advice)
    const onDone = vi.fn()
    const { container } = show(mock, <PhotoPanel areas={[home]} onDone={onDone} />)
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')
    if (input === null) throw new Error('no file input')
    // A few PNG-signature bytes: jsdom has no canvas, so the original goes as it is.
    const photo = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])], 'desk.png', {
      type: 'image/png',
    })
    fireEvent.change(input, { target: { files: [photo] } })
    fireEvent.click(await screen.findByRole('button', { name: 'Get tips and tasks' }))
    await screen.findByText('A desk under a few piles of paper.')
    const boxes = screen.getAllByRole('checkbox')
    expect(boxes.map((b) => b.getAttribute('aria-checked'))).toEqual([
      'true',
      'true',
      'true',
      'false',
    ])
    fireEvent.click(screen.getByRole('button', { name: 'Add 3 tasks' }))
    await waitFor(() => {
      expect(onDone).toHaveBeenCalledOnce()
    })
    const sent = mock.calls.find((c) => c.action === 'todo.fromPhoto')?.input
    expect(sent).toMatchObject({ mediaType: 'image/png', image: 'iVBORwECAw==' })
    expect(mock.calls.find((c) => c.action === 'todo.addMany')?.input).toEqual({
      tasks: [
        { title: 'Bin the junk mail', area: 'a1', minutes: 5 },
        { title: 'Stack the books', minutes: 5 },
        { title: 'File the letters', area: 'a1', minutes: 10 },
      ],
      suggestion: 's1',
    })
  })
})
