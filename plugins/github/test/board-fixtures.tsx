// Two invented boards for the Board view's tests (#1246, #1247, #1248, #1305, #1308), on MockCore:
// alpha with four lanes (Later and Done folded), a findings card, a milestone waiting on the owner,
// one past its due day and a card with no lane; beta with one milestone. The issues' kept
// summaries are none unless a test gives some. Every name here is made up.
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { QueryClient } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, vi } from 'vitest'
import {
  board,
  boards,
  deleteIssue,
  deleteMilestone,
  issueSummaries,
  refreshBoards,
  Snapshot,
  status,
  summarizeIssues,
  type Board,
  type BoardCard,
  type BoardIssue,
  type Boards,
  type BoardView,
  type IssueSummary,
} from '../contract.ts'
import Widget from '../ui/index.tsx'

export const NOW = new Date('2026-11-20T16:09:00.000Z')
export const ago = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString()

export const ALPHA = 'example-account/alpha'
export const BETA = 'example-account/beta'

export const SNAPSHOT: Snapshot = Snapshot.parse({
  account: 'example-account',
  repos: [],
  totals: { open: 0, failing: 0, merged: 0, runnersOnline: 0, runnersTotal: 0, runnersBusy: 0 },
  checkedAt: NOW.toISOString(),
  error: null,
  callsLeft: 4812,
  tokenKind: 'classic',
  scopes: ['project', 'repo'],
  settings: { repos: [] },
})

const card = (number: number, over: Partial<BoardCard>): BoardCard => ({
  number,
  code: null,
  title: `Card ${String(number)}`,
  milestone: number,
  lane: null,
  closed: 0,
  total: 0,
  waitsOnOwner: false,
  dueOn: null,
  ...over,
})

export const LANES: Board['lanes'] = [
  { id: 'L1', name: 'Everyday', done: false, folded: false },
  { id: 'L2', name: 'Advanced', done: false, folded: false },
  { id: 'L3', name: 'Later', done: false, folded: true },
  { id: 'L4', name: 'Done', done: true, folded: true },
]

export const ALPHA_BOARD: Board = {
  repo: ALPHA,
  lanes: LANES,
  cards: [
    card(900, { title: 'Findings', milestone: null, lane: 'L1', closed: 0, total: 4 }),
    card(101, {
      code: 'O12',
      title: 'Gizmo console',
      milestone: 12,
      lane: 'L1',
      closed: 70,
      total: 75,
    }),
    card(102, {
      code: 'O13',
      title: 'A prompt on the zorb',
      milestone: 13,
      lane: 'L1',
      closed: 18,
      total: 19,
      waitsOnOwner: true,
    }),
    card(103, {
      code: 'O14',
      title: 'Frobnicator rules',
      milestone: 14,
      lane: 'L1',
      closed: 20,
      total: 21,
      dueOn: ago(48),
    }),
    card(110, {
      code: 'O20',
      title: 'Wibble talk',
      milestone: 20,
      lane: 'L2',
      closed: 7,
      total: 11,
    }),
    card(111, {
      code: 'O21',
      title: 'Quux portal',
      milestone: 21,
      lane: 'L2',
      closed: 25,
      total: 25,
    }),
    card(120, {
      code: 'O30',
      title: 'Someday widget',
      milestone: 30,
      lane: 'L3',
      closed: 0,
      total: 3,
    }),
    card(130, { code: 'O1', title: 'Old base', milestone: 1, lane: 'L4', closed: 16, total: 16 }),
    card(140, { title: 'Loose card', milestone: 40, lane: null, closed: 1, total: 2 }),
  ],
  waitsOnOwner: true,
  error: null,
}

export const BETA_BOARD: Board = {
  repo: BETA,
  lanes: [
    { id: 'B1', name: 'Everyday', done: false, folded: false },
    { id: 'B2', name: 'Done', done: true, folded: true },
  ],
  cards: [
    card(201, { code: 'O5', title: 'Beta start', milestone: 5, lane: 'B1', closed: 2, total: 40 }),
  ],
  waitsOnOwner: false,
  error: null,
}

export const BOARDS: Boards = {
  boards: [ALPHA_BOARD, BETA_BOARD],
  access: 'ready',
  checkedAt: NOW.toISOString(),
  error: null,
}

const issue = (number: number, over: Partial<BoardIssue> = {}): BoardIssue => ({
  number,
  title: `Issue ${String(number)}`,
  open: true,
  openedAt: ago(48),
  waitsOnOwner: false,
  updatedAt: ago(24),
  ...over,
})

/**
 * Milestone 12's issues (card 101): three open (a bug, and one waiting on the owner for 40 days),
 * and one of its 70 closed.
 */
export const ISSUES_12: BoardIssue[] = [
  issue(1172, { title: 'Tiles redraw on a display change' }),
  issue(1166, {
    title: 'A rail value cut mid-word',
    openedAt: ago(5),
    updatedAt: ago(4),
    bug: true,
  }),
  issue(1140, { title: 'Second monitor at 150%', waitsOnOwner: true, openedAt: ago(40 * 24) }),
  issue(1100, { title: 'An old fixed thing', open: false }),
]

/** Milestone 20's one open issue (card 110). */
export const ISSUES_20: BoardIssue[] = [issue(1190, { title: 'Wibble on a slow line' })]

/** The findings card's bugs (card 900): open, with no milestone. */
export const FINDINGS: BoardIssue[] = [
  issue(1201, { title: 'A tile flickers on wake' }),
  issue(1202, { title: 'The badge says stale too soon' }),
]

export const MILESTONES: BoardView['milestones'] = [
  { number: 12, code: 'O12', title: 'Gizmo console' },
  { number: 13, code: 'O13', title: 'A prompt on the zorb' },
  { number: 20, code: 'O20', title: 'Wibble talk' },
]

/** What `github.board` answers: a card's issues, by the card's number, or the board alone. */
export function viewOf(
  b: Board,
  card: number | undefined,
  issues: Record<number, BoardIssue[]> = { 101: ISSUES_12, 110: ISSUES_20, 900: FINDINGS },
): BoardView {
  const list = card === undefined ? [] : (issues[card] ?? [])
  const cardOf = b.cards.find((c) => c.number === card)
  return {
    repo: b.repo,
    lanes: b.lanes,
    cards: cardOf === undefined ? b.cards : [cardOf],
    milestones: MILESTONES,
    issues: list,
    openIssues: list.filter((i) => i.open).length,
    closedIssues: card === 101 ? 70 : list.filter((i) => !i.open).length,
  }
}

let client: CoreClient | undefined

/** Each board test: the clock fixed, storage empty, and everything cleaned up after. */
export function useBoardTest(): void {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    localStorage.clear()
  })
  afterEach(() => {
    cleanup()
    client?.close()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })
}

/** Takes the body down and closes its client, for a second `show` in one test. */
export function unshow(): void {
  cleanup()
  client?.close()
  client = undefined
}

/**
 * A MockCore with the snapshot, the boards and each board's view, Look again, and the issues'
 * summaries: `held` are the ones the table holds, and a press writes nothing unless a test says.
 * Every press is recorded in `calls`, so a test can say none was made; so is every delete, which
 * answers done unless a test says otherwise (the board it reads stays as it was).
 */
export function boardCore(
  over: Partial<Boards> = {},
  held: IssueSummary[] = [],
  issues?: Record<number, BoardIssue[]>,
): MockCore {
  const data = { ...BOARDS, ...over }
  return new MockCore()
    .handle(status, () => SNAPSHOT)
    .handle(boards, () => data)
    .handle(refreshBoards, () => data)
    .handle(board, (input) => {
      const b = data.boards.find((x) => x.repo === input.repo)
      if (b === undefined) throw new Error('unknown repo')
      // The pane asks by card; never by milestone and card together.
      if (input.milestone !== undefined && input.card !== undefined) throw new Error('both')
      return viewOf(b, input.card, issues)
    })
    .handle(issueSummaries, (input) => ({
      summaries: held.filter((s) => input.numbers.includes(s.number)),
    }))
    .handle(summarizeIssues, () => ({ asked: 0, summaries: [] }))
    .handle(deleteIssue, (input) => ({
      closed: 1,
      line: `#${String(input.issue)} is closed as not planned.`,
    }))
    .handle(deleteMilestone, () => ({
      closed: 0,
      open: 0,
      milestoneGone: true,
      cardClosed: true,
      finished: true,
      line: 'The milestone is deleted.',
    }))
}

/** A kept summary of an issue, written when it was last changed `hours` ago. */
export const kept = (number: number, summary: string, hours = 24): IssueSummary => ({
  number,
  summary,
  issueUpdatedAt: ago(hours),
})

/** Renders the body on a mock, on the Board view unless told otherwise. */
export function show(mock: MockCore, view: 'board' | 'pulls' | null = 'board', extra?: ReactNode) {
  if (view !== null) localStorage.setItem('silas.github.view', view)
  client = mock.client({ plugin: 'github' })
  render(
    <CoreProvider
      client={client}
      queryClient={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {extra}
      <Widget />
    </CoreProvider>,
  )
  return mock
}

/** A milestone's card on the board. */
export function row(number: number): HTMLElement {
  const el = document.querySelector<HTMLElement>(`[data-card="${String(number)}"]`)
  if (el === null) throw new Error(`No card ${String(number)}`)
  return el
}

/** The card picked on the board: its number. */
export const pickedCard = () =>
  document.querySelector('[data-card][aria-current="true"]')?.getAttribute('data-card') ?? null

/** The board's columns, once the boards are read. */
export const lanes = () => screen.findByRole('group', { name: 'Lanes' })

/** The cards of a lane's column, top to bottom. */
export const lane = (name: string) =>
  [
    ...screen
      .getByRole('group', { name: 'Lanes' })
      .querySelectorAll(`section[aria-label="${name}"] [data-card]`),
  ].map((e) => Number(e.getAttribute('data-card')))

/** The picked issue: its number. */
export const pickedIssue = () =>
  document
    .querySelector('[data-issue] [aria-current="true"]')
    ?.closest('[data-issue]')
    ?.getAttribute('data-issue') ?? null

/** The panel over the board's right side. */
export const pane = () => screen.getByRole('region', { name: 'Picked milestone' })

/** A press on a card, and its panel with its open issues read. */
export async function openPanel(card: number): Promise<HTMLElement> {
  fireEvent.click(row(card))
  const p = await screen.findByRole('region', { name: 'Picked milestone' })
  await within(p).findByRole('list', { name: 'Open issues' })
  return p
}
