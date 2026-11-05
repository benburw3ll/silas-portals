// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { CoreClient } from '@widgetbutler/sdk/client'
import { CoreProvider } from '@widgetbutler/sdk/react'
import { MockCore } from '@widgetbutler/sdk/testing'
import { afterEach, describe, expect, it } from 'vitest'
import type { z } from 'zod'
import {
  ask,
  dashboard,
  DAYS,
  editPlan,
  endDay,
  importPdf,
  move,
  split,
  toggle,
  type Dashboard,
} from '../contract.ts'
import Widget from '../ui/index.tsx'

const cells = (due: (d: string) => boolean, done: string[] = []) =>
  DAYS.map((day) => ({ day, due: due(day), done: done.includes(day) }))

function data(mode: Dashboard['mode'] = 'write'): z.input<typeof dashboard.output> {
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
          { id: 'a2', text: 'Eggs (3)', optional: false, cells: cells(() => true) },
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
            cells: cells((d) => d === 'Mon' || d === 'Fri'),
          },
        ],
      },
    ],
    loggedDays: 4,
    editing: false,
    mode,
    parity:
      mode === 'shadow'
        ? { state: 'match', parts: [], checkedAt: '2026-03-04T18:00:00.000Z' }
        : null,
    updatedAt: new Date().toISOString(),
  }
}

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
})

function show(mode: Dashboard['mode'] = 'write') {
  const mock = new MockCore()
    .handle(dashboard, () => data(mode))
    .handle(toggle, () => data(mode))
    .handle(split, () => data(mode))
    .handle(move, () => data(mode))
    .handle(importPdf, () => data(mode))
    .handle(endDay, () => ({ ok: true, result: 'Ended Wed.' }))
    .handle(editPlan, () => ({ ok: true, result: 'Swapped oats for toast.' }))
    .handle(ask, () => ({ ok: true, answer: 'You skip eggs.' }))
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
  it('shows the streak, the split and the week as v0.1 did', async () => {
    show()
    expect(await screen.findByText('🔥 2 day streak')).toBeTruthy()
    expect(screen.getByRole('button', { name: '✔ 1. Push' }).getAttribute('aria-pressed')).toBe(
      'true',
    )
    expect(screen.getByRole('button', { name: 'End Wed' })).toBeTruthy()
    const pins = screen.getByRole('region', { name: 'Pins' })
    // A pin shows a cell only on the days it's due.
    expect(
      within(pins)
        .getAllByRole('button')
        .map((b) => b.getAttribute('aria-label')),
    ).toEqual(['Vitamin D (1 cap) on Mon', 'Vitamin D (1 cap) on Fri'])
    expect(
      screen.getByRole('button', { name: 'Oats (1 cup) on Mon' }).getAttribute('aria-pressed'),
    ).toBe('true')
  })

  it('ticks a cell, switches a chip, ends the day', async () => {
    const mock = show()
    fireEvent.click(await screen.findByRole('button', { name: 'Oats (1 cup) on Mon' }))
    fireEvent.click(screen.getByRole('button', { name: 'Eggs (3) on Wed' }))
    fireEvent.click(screen.getByRole('button', { name: '○ 2. Pull' }))
    fireEvent.click(screen.getByRole('button', { name: 'reset' }))
    fireEvent.click(screen.getByRole('button', { name: 'End Wed' }))
    await waitFor(() => {
      expect(inputs(mock, 'meal.toggle')).toEqual([
        { day: 'Mon', id: 'a1', done: false },
        { day: 'Wed', id: 'a2', done: true },
      ])
      expect(inputs(mock, 'meal.split')).toEqual([{ name: 'Pull', reset: false }, { reset: true }])
      expect(inputs(mock, 'meal.end_day')).toEqual([{}])
    })
  })

  it('moves a food when it’s dropped on another meal', async () => {
    const mock = show()
    const rice = await screen.findByText('Rice (1 cup)')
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

  it('changes the plan with AI, and answers questions in its Ask panel', async () => {
    const mock = show()
    fireEvent.change(await screen.findByLabelText('Change the plan'), {
      target: { value: 'toast instead of oats' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    expect(await screen.findByText('Swapped oats for toast.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Ask AI' }))
    const panel = screen.getByRole('region', { name: 'Ask about my results' })
    expect(within(panel).getByText('4 logged days so far')).toBeTruthy()
    fireEvent.click(within(panel).getByRole('button', { name: 'Ask' }))
    expect(await within(panel).findByText('You skip eggs.')).toBeTruthy()
    expect(inputs(mock, 'meal.edit_plan')).toEqual([{ change: 'toast instead of oats' }])
    expect(inputs(mock, 'meal.ask')).toEqual([
      { question: 'What have I been missing most, and any patterns?' },
    ])
  })

  it('sends a picked PDF to the import', async () => {
    const mock = show()
    const file = new File(['%PDF-1.7 synthetic'], 'plan.pdf', { type: 'application/pdf' })
    fireEvent.change(await screen.findByLabelText('Plan PDF'), { target: { files: [file] } })
    expect(await screen.findByText('New plan loaded ✔')).toBeTruthy()
    expect(inputs(mock, 'meal.import_pdf')).toEqual([{ pdf: btoa('%PDF-1.7 synthetic') }])
  })

  it('is read-only in shadow mode, and shows the parity', async () => {
    show('shadow')
    expect(
      await screen.findByText(
        /Read-only until the cutover: v0.1 still owns the plan\. Matches v0.1/,
      ),
    ).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'End Wed' }).disabled).toBe(true)
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Eggs (3) on Wed' }).disabled,
    ).toBe(true)
  })
})
