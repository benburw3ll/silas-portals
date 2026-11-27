// @vitest-environment jsdom
// The issues' summaries in the board's panel (#1308), on MockCore with invented issues and
// summaries: AI is asked only on the button's press, the button says what a press would do, each
// summary shows under its own title as the plain characters it holds, and a refused press shows
// core's own words.
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { MockActionError, type MockCore } from '@silas/sdk/testing'
import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { issueSummaries, summarizeIssues, type BoardIssue, type IssueSummary } from '../contract.ts'
import { staleSummary } from '../ui/board.tsx'
import {
  ago,
  ALPHA,
  boardCore,
  kept,
  lanes,
  openPanel,
  pane,
  row,
  show,
  unshow,
  useBoardTest,
} from './board-fixtures.tsx'

useBoardTest()

type Summarized = z.output<(typeof summarizeIssues)['output']>

const settle = () => new Promise((r) => setTimeout(r, 20))
const button = () => within(pane()).getByRole('button', { name: /^Summari/ })
const summaryOf = (n: number) =>
  pane().querySelector<HTMLElement>(`[data-issue="${String(n)}"] [data-summary]`)
const callsOf = (mock: MockCore, name: string) =>
  mock.calls.filter((c) => c.action === name).map((c) => c.input)

/** A core whose table starts empty and keeps what each press writes. */
function writingCore(written: IssueSummary[]) {
  const table: IssueSummary[] = []
  const mock = boardCore()
    .handle(issueSummaries, (input) => ({
      summaries: table.filter((s) => input.numbers.includes(s.number)),
    }))
    .handle(summarizeIssues, () => {
      table.push(...written)
      return { asked: written.length, summaries: written }
    })
  return mock
}

async function opened(card = 101) {
  await lanes()
  await openPanel(card)
  // The kept ones are read before the button says anything.
  await waitFor(() => {
    expect(button()).toHaveProperty('disabled', button().textContent === 'Summarized')
  })
}

describe('the issues’ summaries', () => {
  it('never asks AI on opening the panel, refreshing the board or picking rows', async () => {
    const mock = boardCore()
    show(mock)
    await opened()
    // The panel read the kept ones of its open issues, the closed one not among them.
    expect(callsOf(mock, issueSummaries.name)).toContainEqual({
      repo: ALPHA,
      numbers: [1140, 1166, 1172],
    })
    fireEvent.click(within(pane()).getByRole('button', { name: /^#1166 / }))
    fireEvent.keyDown(window, { key: 'ArrowDown' })
    fireEvent.keyDown(window, { key: 'Enter' })
    fireEvent.click(screen.getByRole('button', { name: 'Read the boards again' }))
    fireEvent.click(row(900))
    await within(pane()).findByRole('list', { name: 'Open issues' })
    fireEvent.click(row(101))
    await within(pane()).findByRole('list', { name: 'Open issues' })
    await settle()
    expect(callsOf(mock, summarizeIssues.name)).toEqual([])
    expect(button().textContent).toBe('Summarize with AI')
  })

  it('asks once on a press, with the repo and the card, and shows each summary under its own title', async () => {
    const mock = writingCore([
      kept(1172, 'Tiles draw again after a display change; the second screen is left.'),
      kept(1166, 'A long rail value is cut at a word, not mid-word.', 4),
      kept(1140, 'The second monitor at 150% lays out like the first.'),
    ])
    show(mock)
    await opened()
    const reads = callsOf(mock, issueSummaries.name).length
    fireEvent.click(button())
    await waitFor(() => {
      expect(summaryOf(1172)?.textContent).toBe(
        'Tiles draw again after a display change; the second screen is left.',
      )
    })
    expect(summaryOf(1166)?.textContent).toBe('A long rail value is cut at a word, not mid-word.')
    expect(summaryOf(1140)?.textContent).toBe('The second monitor at 150% lays out like the first.')
    expect(callsOf(mock, summarizeIssues.name)).toEqual([{ repo: ALPHA, card: 101 }])
    // Read again after the press; every one is fresh now.
    expect(callsOf(mock, issueSummaries.name).length).toBeGreaterThan(reads)
    expect(button().textContent).toBe('Summarized')
    expect(button()).toHaveProperty('disabled', true)
    // A closed issue is neither read nor shown with a summary.
    fireEvent.click(within(pane()).getByRole('button', { name: /Closed 70/ }))
    expect(pane().querySelector('[data-closed-issue] [data-summary]')).toBeNull()
  })

  it('says what a press would do: with AI, the count of new ones, Summarized, Summarizing…', async () => {
    show(boardCore())
    await opened()
    expect(button().textContent).toBe('Summarize with AI')
    unshow()
    // One fresh, one written before its issue's last change, one missing: two new.
    show(boardCore({}, [kept(1172, 'Fresh.'), kept(1166, 'Old.', 24)]))
    await opened()
    await waitFor(() => {
      expect(button().textContent).toBe('Summarize 2 new')
    })
    expect(button()).toHaveProperty('disabled', false)
    unshow()
    show(boardCore({}, [kept(1172, 'One.'), kept(1166, 'Two.', 4), kept(1140, 'Three.')]))
    await opened()
    await waitFor(() => {
      expect(button().textContent).toBe('Summarized')
    })
    expect(button()).toHaveProperty('disabled', true)
    unshow()
    const answer = Promise.withResolvers<Summarized>()
    show(boardCore().handle(summarizeIssues, () => answer.promise))
    await opened()
    fireEvent.click(button())
    await waitFor(() => {
      expect(button().textContent).toBe('Summarizing…')
    })
    expect(button()).toHaveProperty('disabled', true)
    answer.resolve({ asked: 0, summaries: [] })
    await waitFor(() => {
      expect(button().textContent).toBe('Summarize with AI')
    })
  })

  it('marks a summary written before its issue’s last change', async () => {
    show(boardCore({}, [kept(1166, 'Old words.', 24), kept(1172, 'Fresh words.')]))
    await opened()
    await waitFor(() => {
      expect(summaryOf(1166)?.textContent).toBe('Old words.')
    })
    const stale = (n: number) => pane().querySelector(`[data-issue="${String(n)}"] [data-stale]`)
    expect(stale(1166)?.textContent).toBe('written before its last change')
    expect(stale(1172)).toBeNull()
    // An issue with no last change on record is never stale.
    const bare: BoardIssue = {
      number: 7,
      title: 'Bare',
      open: true,
      openedAt: ago(9),
      waitsOnOwner: false,
    }
    expect(staleSummary(bare, kept(7, 'Words.', 900))).toBe(false)
  })

  it('shows core’s own words when the caps refuse, keeps nothing in the rows, and clears them on the next press', async () => {
    const words =
      'This would pass the daily AI cap of $1.00: $1.00 is spent or in progress today, and this call could cost up to $0.02. It resets at midnight.'
    let refuse = true
    const mock = boardCore().handle(summarizeIssues, () => {
      if (refuse) throw new MockActionError('ai_cap_reached', words, 429)
      return { asked: 0, summaries: [] }
    })
    show(mock)
    await opened()
    const reads = callsOf(mock, issueSummaries.name).length
    fireEvent.click(button())
    const line = await within(pane()).findByRole('alert')
    expect(line.textContent).toBe(words)
    expect(line.style.color).toBe('var(--wb-tone-bad)')
    expect(pane().querySelectorAll('[data-summary]')).toHaveLength(0)
    // The kept ones are read again after a failed press too.
    await waitFor(() => {
      expect(callsOf(mock, issueSummaries.name).length).toBeGreaterThan(reads)
    })
    refuse = false
    await waitFor(() => {
      expect(button()).toHaveProperty('disabled', false)
    })
    fireEvent.click(button())
    await waitFor(() => {
      expect(within(pane()).queryByRole('alert')).toBeNull()
    })
    expect(callsOf(mock, summarizeIssues.name)).toHaveLength(2)
  })

  it('shows a summary as the plain characters it holds: no markup, no element, no link', async () => {
    const text = '<b>bold</b> <img src=x onerror=alert(1)> [a link](https://example.test)'
    show(boardCore({}, [kept(1172, text)]))
    await opened()
    await waitFor(() => {
      expect(summaryOf(1172)?.textContent).toBe(text)
    })
    const shown = summaryOf(1172)
    expect(shown?.childNodes).toHaveLength(1)
    expect(shown?.firstChild?.nodeType).toBe(Node.TEXT_NODE)
    expect(pane().querySelector('b, img')).toBeNull()
    expect(pane().querySelector('a[href*="example.test"]')).toBeNull()
    // Nothing built from it: no hover title, no link.
    const attributes = [...pane().querySelectorAll('*')].flatMap((el) =>
      [...el.attributes].map((a) => a.value),
    )
    expect(attributes.some((v) => v.includes('example.test') || v.includes('bold'))).toBe(false)
  })

  it('has one Summarize button, in the panel’s head, none on an issue’s row, and none with no open issue', async () => {
    show(boardCore())
    await opened()
    expect(within(pane()).getAllByRole('button', { name: /summar/i })).toHaveLength(1)
    for (const li of pane().querySelectorAll<HTMLElement>('[data-issue]')) {
      expect(within(li).queryByRole('button', { name: /summar/i })).toBeNull()
    }
    fireEvent.click(row(103))
    await within(pane()).findByText('No open issues.')
    expect(within(pane()).queryByRole('button', { name: /summar/i })).toBeNull()
  })
})
