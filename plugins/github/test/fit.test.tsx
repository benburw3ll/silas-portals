// @vitest-environment jsdom
// GitHub's body in the console (#1271, ADR-0069 decision 6), on MockCore with invented
// repositories, pull requests, milestones and issues whose titles, branches and names are long. The
// pane hears the body's narrowest width (its min-content), so a line that never wraps and is never
// cut would hold it wider than the pane. jsdom has no layout, so this holds the styles: every long
// line wraps, or is cut on one line in a box that may shrink, with the whole text on hover; and
// grown, Pulls sets its repositories side by side and Board's columns narrow so four lanes fit.
// GitHub is off in the e2e home, so the room check never opens it: apps/ui/e2e/github.spec.ts
// measures both views in a browser on routed answers. Synthetic data only.
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { WidgetPageContext, type WidgetPage } from '@silas/ui'
import { QueryClient } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  board,
  boards,
  Snapshot,
  status,
  type Board,
  type BoardCard,
  type BoardIssue,
  type Pull,
} from '../contract.ts'
import Widget from '../ui/index.tsx'

const NOW = new Date('2026-11-20T16:09:00.000Z')
const ago = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString()

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  localStorage.clear()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

/** 190 characters, with spaces. */
const LONG =
  'Zorbulon quillet varnish: the lintwhistle ostrander reads every gadget twice, keeps the frobnicator in step with the wibble, and never plinks the zorb before the owner says so in the console'
/** 41 characters with no space: a branch, or a word no line can break. */
const BARE = 'feat/zorbulon-familysize-refill-code-2026'
const ACCOUNT = 'zorbulon-example-account'
/** A repository's name of 98 characters, about all GitHub allows, and no space in it. */
const NAME =
  'zorbulon-quillet-varnish-lintwhistle-ostrander-frobnicator-wibble-gadget-plinks-the-zorb-every-day'
const LONGEST = `${ACCOUNT}/${NAME}`
const OTHER = `quillet-varnish-lintwhistle-ostrander/${NAME}`
/** A long name, then words: 146 characters, under a title's 200. */
const MIXED = `${NAME} plinks the zorb before the owner says so`
const LANE = 'Waiting on a decision from the owner before anything here moves on'
/** What a line may hold whole: the long words. */
const LONG_WORDS = [LONG, BARE, NAME]

const pull = (repo: string, number: number, over: Partial<Pull> = {}): Pull => ({
  number,
  title: `${LONG} ${BARE}`,
  url: `https://github.com/${repo}/pull/${String(number)}`,
  branch: number % 2 === 0 ? BARE : `${BARE}-${NAME}`,
  draft: number % 3 === 0,
  author: 'example-bot',
  summary: LONG,
  checks: number % 2 === 0 ? 'failing' : 'running',
  openedAt: ago(30),
  updatedAt: ago(2),
  mergedAt: null,
  ...over,
})

const SNAPSHOT = Snapshot.parse({
  account: ACCOUNT,
  repos: [
    {
      name: LONGEST,
      url: `https://github.com/${LONGEST}`,
      runners: { total: 6, online: 6, busy: 2 },
      open: [pull(LONGEST, 1284), pull(LONGEST, 1283)],
      merged: [pull(LONGEST, 1280, { mergedAt: ago(3) })],
    },
    {
      name: OTHER,
      url: `https://github.com/${OTHER}`,
      runners: { total: 2, online: 0, busy: 0 },
      open: [pull(OTHER, 77)],
      merged: [],
    },
    {
      name: `${ACCOUNT}/${NAME}-x`,
      url: `https://github.com/${ACCOUNT}/x`,
      runners: null,
      open: [],
      merged: [],
    },
  ],
  totals: { open: 3, failing: 1, merged: 1, runnersOnline: 6, runnersTotal: 8, runnersBusy: 2 },
  checkedAt: NOW.toISOString(),
  error: null,
  callsLeft: 4812,
  tokenKind: 'classic',
  scopes: ['project', 'repo'],
  settings: { repos: [] },
})

const card = (number: number, lane: string, over: Partial<BoardCard> = {}): BoardCard => ({
  number,
  code: `O${String(number - 100)}`,
  title: LONG,
  milestone: number - 100,
  lane,
  closed: 7,
  total: 12,
  waitsOnOwner: false,
  dueOn: null,
  ...over,
})
const BOARD = (repo: string): Board => ({
  repo,
  lanes: [
    { id: 'L1', name: 'Everyday', done: false, folded: false },
    { id: 'L2', name: LANE, done: false, folded: false },
    { id: 'L4', name: 'Done', done: true, folded: true },
  ],
  cards: [
    card(900, 'L1', { code: null, title: 'Findings', milestone: null, closed: 0, total: 4 }),
    card(140, 'L1', { waitsOnOwner: true }),
    card(141, 'L1', { title: BARE }),
    card(142, 'L2', { title: MIXED }),
    card(101, 'L4', { closed: 12 }),
  ],
  waitsOnOwner: true,
  error: null,
})
const ISSUES: BoardIssue[] = [
  { number: 1300, title: LONG, open: true, openedAt: ago(24), waitsOnOwner: false },
  { number: 1301, title: BARE, open: true, openedAt: ago(48), waitsOnOwner: true },
  { number: 1302, title: NAME, open: true, openedAt: ago(72), waitsOnOwner: false },
  { number: 1200, title: MIXED, open: false, openedAt: ago(400), waitsOnOwner: false },
]

function show(page: WidgetPage) {
  const mock = new MockCore()
    .handle(status, () => SNAPSHOT)
    .handle(boards, () => ({
      boards: [LONGEST, OTHER].map(BOARD),
      access: 'ready' as const,
      checkedAt: NOW.toISOString(),
      error: null,
    }))
    .handle(board, (input) => {
      const b = BOARD(input.repo)
      return {
        repo: b.repo,
        lanes: b.lanes,
        cards: b.cards.filter((c) => input.card === undefined || c.number === input.card),
        milestones: [40, 41, 42].map((n) => ({ number: n, code: `O${String(n)}`, title: LONG })),
        issues: input.card === undefined ? [] : ISSUES,
        openIssues: input.card === undefined ? 0 : 3,
        closedIssues: input.card === undefined ? 0 : 1,
      }
    })
  const client = mock.client({ plugin: 'github' })
  return render(
    <CoreProvider
      client={client}
      queryClient={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <WidgetPageContext.Provider value={page}>
        <Widget />
      </WidgetPageContext.Provider>
    </CoreProvider>,
  )
}

/** The element and its parents up to the body, nearest first. */
function upFrom(el: HTMLElement, root: HTMLElement): HTMLElement[] {
  const chain: HTMLElement[] = []
  for (let at: HTMLElement | null = el; at !== null && at !== root; at = at.parentElement) {
    chain.push(at)
  }
  return chain
}

/** The longest word of a text: what a line can't break without overflow-wrap. */
const longestWord = (text: string) => Math.max(...text.split(/\s+/).map((w) => w.length))

/**
 * Every element whose own text holds a long title, branch or name. Either it is cut on one line:
 * the nearest box keeping it whole (nowrap) is, or sits in, a box that clips (overflow hidden) and
 * may shrink (min-width 0, or a max-width), with the whole text on hover within three boxes up.
 * Or it wraps: no box keeps it whole, and a word longer than 24 characters breaks anywhere. A
 * line cut after its lines (a clamp) has the whole text on hover too. Options of a select are
 * never laid out.
 */
function expectEveryLongLineFits(root: HTMLElement) {
  const holders = [...root.querySelectorAll<HTMLElement>('*')].filter(
    (el) =>
      el.closest('select') === null &&
      [...el.childNodes].some(
        (n) =>
          n.nodeType === n.TEXT_NODE && LONG_WORDS.some((s) => (n.textContent ?? '').includes(s)),
      ),
  )
  expect(holders.length).toBeGreaterThan(8)
  for (const el of holders) {
    const chain = upFrom(el, root)
    const text = el.textContent
    const own = [...el.childNodes]
      .filter((n) => n.nodeType === n.TEXT_NODE)
      .map((n) => n.textContent ?? '')
      .join('')
    const hover = chain
      .slice(0, 4)
      .map((at) => at.getAttribute('title') ?? '')
      .join('\n')
    const whole = chain.findIndex((at) => at.style.whiteSpace === 'nowrap')
    const clamped = el.style.getPropertyValue('-webkit-line-clamp') !== ''
    if (whole >= 0) {
      const clips = chain
        .slice(0, whole + 1)
        .some(
          (at) =>
            at.style.overflow === 'hidden' &&
            (at.style.minWidth === '0px' || at.style.maxWidth !== ''),
        )
      expect(clips, `kept whole and never cut: ${text}`).toBe(true)
    } else {
      const wraps = chain.find((at) => at.style.overflowWrap !== '')?.style.overflowWrap
      if (longestWord(own) > 24) expect(wraps, `a long word never breaks: ${text}`).toBe('anywhere')
    }
    if (whole >= 0 || clamped) {
      for (const s of LONG_WORDS) {
        if (own.includes(s)) expect(hover, `cut with no whole text on hover: ${text}`).toContain(s)
      }
    }
  }
}

describe("GitHub's body with long titles and names (#1271)", () => {
  for (const [where, page] of [
    ['in the pane', { page: false }],
    ['in the grown console', { page: true, popIn: () => undefined }],
  ] as const) {
    it(`wraps or cuts every long line in both views, ${where}`, async () => {
      localStorage.setItem('silas.github.view', 'pulls')
      const { container } = show(page)
      await screen.findByRole('region', { name: LONGEST })
      fireEvent.click(screen.getByRole('button', { name: /Merged today/ }))
      const body = container.querySelector<HTMLElement>('[data-wb-family]')
      if (body === null) throw new Error('no body')
      expectEveryLongLineFits(body)
      // Grown, the repositories sit side by side, as many as fit; in the pane, one under another.
      const repos = container.querySelector<HTMLElement>('[data-gh-repos]')
      if (page.page)
        expect(repos?.style.gridTemplateColumns).toMatch(/auto-fit.*minmax\(min\(100%, 420px\)/)
      else expect(repos).toBeNull()

      fireEvent.click(screen.getByRole('tab', { name: /^Board/ }))
      // A card's issues are in its panel: a press on the card opens it.
      fireEvent.click(await screen.findByRole('button', { name: /^O40 / }))
      const issue = await screen.findByRole('button', { name: `#1300 ${LONG}` })
      fireEvent.click(issue)
      fireEvent.click(screen.getByRole('button', { name: /^Closed/ }))
      await screen.findByText(MIXED, { selector: '[data-closed-issue] span' })
      expectEveryLongLineFits(body)
      // A repo's tab is cut at a most, its whole name on hover.
      const tab = screen.getByRole('tab', { name: `${LONGEST}, waits on you` })
      const word = tab.querySelector<HTMLElement>(`[title="${LONGEST}"]`)
      expect(word?.style.maxWidth).toBe('240px')
      // A column keeps about 220 px in the pane, where the board scrolls by column; grown, 200,
      // so four lanes sit side by side. A folded lane is a thin column.
      const board = screen.getByRole('group', { name: 'Lanes' })
      expect(board.style.overflowX).toBe('auto')
      expect(board.style.scrollSnapType).toBe('x mandatory')
      const column = board.querySelector<HTMLElement>('[data-lane="L1"]')
      expect(column?.style.minWidth).toBe(page.page ? '200px' : '220px')
      expect(column?.style.scrollSnapAlign).toBe('start')
      expect(board.querySelector<HTMLElement>('[data-lane="L4"]')?.style.width).toBe('40px')
    })
  }
})
