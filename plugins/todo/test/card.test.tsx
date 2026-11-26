// @vitest-environment jsdom
// To-do's console card (ADR-0032), the `card` glance view: four equal panes in one row, each a
// number over a short label, from the board's counts: the Backlog, done from it this week, today's
// done of planned and the oldest Backlog task's days, a dash with none. Synthetic data only.
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { cleanup, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { board, type Board } from '../contract.ts'
import { manifest } from '../manifest.ts'
import { cards } from '../ui/index.tsx'

const DAY = '2026-03-02'

function boardOf(counts: z.input<typeof Board>['counts']): z.input<typeof Board> {
  return {
    at: '2026-03-02T14:20:00.000Z',
    day: DAY,
    areas: [],
    tasks: [],
    rooms: [],
    running: null,
    next: [],
    today: { blocks: [], done: 0, focusMinutes: 0, closed: false, full: false },
    finding: null,
    counts,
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

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
})

function showCard(counts: z.input<typeof Board>['counts']) {
  const core = new MockCore().handle(board, () => boardOf(counts))
  client = core.client({ plugin: 'todo' })
  return render(createElement(CoreProvider, { client, children: createElement(cards.card) }))
}

/** Each pane's number and label, in order. */
const panes = (list: HTMLElement) =>
  [...list.querySelectorAll<HTMLElement>('[data-pane]')].map((p) => ({
    pane: p.dataset.pane,
    text: [...p.children].map((c) => c.textContent),
  }))

describe("To-do's console card", () => {
  it('shows the four panes in one row with the board’s numbers', async () => {
    showCard({
      backlog: 7,
      backlogDoneWeek: 3,
      todayDone: 1,
      todayPlanned: 4,
      oldestBacklogDays: 12,
    })
    const list = await screen.findByRole('list', { name: 'To-do at a glance' })
    expect(list.style.gridTemplateColumns).toBe('repeat(4, minmax(0, 1fr))')
    expect(panes(list)).toEqual([
      { pane: 'backlog', text: ['7', 'Backlog'] },
      { pane: 'week', text: ['3', 'This week'] },
      { pane: 'today', text: ['1/4', 'Today'] },
      { pane: 'oldest', text: ['12d', 'Oldest'] },
    ])
    // The whole sentence is on hover.
    expect(screen.getByTitle('3 done from the Backlog this week')).toBeTruthy()
    expect(screen.getByTitle('The oldest Backlog task has waited 12 days')).toBeTruthy()
  })

  it('says the oldest with a dash when the Backlog is empty', async () => {
    showCard({
      backlog: 0,
      backlogDoneWeek: 2,
      todayDone: 0,
      todayPlanned: 0,
      oldestBacklogDays: null,
    })
    const list = await screen.findByRole('list', { name: 'To-do at a glance' })
    expect(panes(list).map((p) => p.text[0])).toEqual(['0', '2', '0/0', '--'])
  })

  it('is the first view To-do declares, by the name the hub shows', () => {
    expect(manifest.scene?.glance?.[0]).toEqual({ id: 'card', label: 'Overview', shape: 'card' })
  })
})
