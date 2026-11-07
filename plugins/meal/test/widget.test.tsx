// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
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
import Widget from '../ui/index.tsx'

const cells = (due: (d: string) => boolean, done: string[] = []) =>
  DAYS.map((day) => ({ day, due: due(day), done: done.includes(day) }))

function data(): z.input<typeof dashboard.output> {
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
          { id: 'a1', text: 'Oats (1 cup)', optional: false, cells: cells(() => true, ['Mon']) },
          { id: 'a2', text: 'Eggs (3)', optional: false, cells: cells(() => true, ['Wed']) },
        ],
      },
      {
        name: 'Meal 2',
        pins: false,
        rows: [{ id: 'b1', text: 'Rice (1 cup)', optional: false, cells: cells(() => true) }],
      },
      {
        name: 'Pins',
        pins: true,
        rows: [
          {
            id: 'p1',
            text: 'Vitamin D (1 cap)',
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
    missedMost: [{ item: 'Meal 2: Rice (1 cup)', missed: 2 }],
    lately: [{ date: '2026-03-02', day: 'Mon', perfect: true, done: 4, due: 4, missed: [] }],
  }
}

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
})

function show() {
  const mock = new MockCore()
    .handle(dashboard, () => data())
    .handle(recent, () => history())
    .handle(toggle, () => data())
    .handle(split, () => data())
    .handle(move, () => data())
    .handle(importPdf, () => data())
    .handle(endDay, () => ({ ok: true, result: 'Ended Wed.' }))
    .handle(clearWeek, () => ({ ok: true, result: 'Cleared.' }))
    .handle(editPlan, () => ({ ok: true, result: 'Swapped oats for toast.' }))
    .handle(ask, () => ({ ok: true, answer: 'You skip rice.' }))
  client = mock.client({ plugin: 'meal' })
  render(
    <CoreProvider client={client}>
      <Widget />
    </CoreProvider>,
  )
  return mock
}

const inputs = (mock: MockCore, action: string) =>
  mock.calls.filter((c) => c.action === action).map((c) => c.input)

describe('the meal widget', () => {
  it('shows today: the streak, the week strip, the count, meals and pins due', async () => {
    show()
    expect(await screen.findByText('🔥 2 days')).toBeTruthy()
    expect(screen.getByText('Wednesday, Mar 4')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Mon: 1 of 4' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Wed: 1 of 4' }).getAttribute('aria-pressed')).toBe(
      'true',
    )
    // The amount sits apart from the name.
    expect(screen.getByText('Oats')).toBeTruthy()
    expect(screen.getAllByText('1 cup')).toHaveLength(2)
    expect(
      screen.getByRole('button', { name: 'Eggs (3) on Wed' }).getAttribute('aria-pressed'),
    ).toBe('true')
    expect(
      within(screen.getByRole('region', { name: 'Pins' })).getAllByRole('button'),
    ).toHaveLength(1)
  })

  it('ticks foods and pins, on today or a picked day, and switches the split', async () => {
    const mock = show()
    fireEvent.click(await screen.findByRole('button', { name: 'Oats (1 cup) on Wed' }))
    fireEvent.click(screen.getByRole('button', { name: 'Vitamin D (1 cap) on Wed' }))
    fireEvent.click(screen.getByRole('button', { name: 'Pull' }))
    fireEvent.click(screen.getByRole('button', { name: 'Mon: 1 of 4' }))
    expect(screen.getByText('on Mon', { exact: false })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Oats (1 cup) on Mon' }))
    await waitFor(() => {
      expect(inputs(mock, 'meal.toggle')).toEqual([
        { day: 'Wed', id: 'a1', done: true },
        { day: 'Wed', id: 'p1', done: true },
        { day: 'Mon', id: 'a1', done: false },
      ])
      expect(inputs(mock, 'meal.split')).toEqual([{ name: 'Pull', reset: false }])
    })
  })

  it('ends the day from the menu, and clears the week only on a second tap', async () => {
    const mock = show()
    fireEvent.click(await screen.findByRole('button', { name: 'More' }))
    fireEvent.click(screen.getByRole('button', { name: 'End Wed' }))
    fireEvent.click(screen.getByRole('button', { name: 'Clear this week' }))
    expect(inputs(mock, 'meal.clear_week')).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Tap again to clear' }))
    await waitFor(() => {
      expect(inputs(mock, 'meal.end_day')).toEqual([{}])
      expect(inputs(mock, 'meal.clear_week')).toEqual([{}])
    })
  })

  it('moves a food when it’s dropped on another meal', async () => {
    const mock = show()
    const rice = await screen.findByText('Rice')
    const store = new Map<string, string>()
    const dataTransfer = {
      setData: (k: string, v: string) => store.set(k, v),
      getData: (k: string) => store.get(k) ?? '',
    }
    fireEvent.dragStart(rice, { dataTransfer })
    fireEvent.drop(screen.getByRole('region', { name: 'Meal 1' }), { dataTransfer })
    await waitFor(() => {
      expect(inputs(mock, 'meal.move')).toEqual([{ id: 'b1', to: 'Meal 1' }])
    })
  })

  it('shows four weeks and the stats on the History tab', async () => {
    show()
    fireEvent.click(await screen.findByRole('tab', { name: 'History' }))
    expect(await screen.findByRole('img', { name: '2026-03-02: perfect, 4 of 4' })).toBeTruthy()
    expect(screen.getByRole('img', { name: '2026-03-03: not tracked' })).toBeTruthy()
    expect(screen.getByText('Meal 2: Rice (1 cup)')).toBeTruthy()
    expect(screen.getByText('100%')).toBeTruthy()
  })

  it('changes the plan or asks from one box', async () => {
    const mock = show()
    const box = await screen.findByLabelText('Change the plan or ask')
    fireEvent.change(box, { target: { value: 'toast instead of oats' } })
    fireEvent.click(screen.getByRole('button', { name: 'Change' }))
    expect(await screen.findByText('Swapped oats for toast.')).toBeTruthy()
    fireEvent.change(box, { target: { value: 'what do I miss?' } })
    fireEvent.submit(box)
    expect(await screen.findByText('You skip rice.')).toBeTruthy()
    expect(inputs(mock, 'meal.edit_plan')).toEqual([{ change: 'toast instead of oats' }])
    expect(inputs(mock, 'meal.ask')).toEqual([{ question: 'what do I miss?' }])
  })

  it('sends a picked PDF to the import', async () => {
    const mock = show()
    fireEvent.click(await screen.findByRole('button', { name: 'More' }))
    const file = new File(['%PDF-1.7 synthetic'], 'plan.pdf', { type: 'application/pdf' })
    fireEvent.change(screen.getByLabelText('Plan PDF'), { target: { files: [file] } })
    expect(await screen.findByText('New plan loaded ✓')).toBeTruthy()
    expect(inputs(mock, 'meal.import_pdf')).toEqual([{ pdf: btoa('%PDF-1.7 synthetic') }])
  })
})
