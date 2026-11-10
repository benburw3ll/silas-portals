// @vitest-environment jsdom
// Quit That's research in the widget (#444): the review in the settings and the check-in's
// finding (with the inspiring line, #446, under it), against a mock core with synthetic data.
import { cleanup, render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { afterEach, describe, expect, it } from 'vitest'
import type { z } from 'zod'
import {
  checkIn,
  dashboard,
  evidence,
  importEvidence,
  reviewEvidence,
  type EvidenceItem,
} from '../contract.ts'
import Widget from '../ui/index.tsx'

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
})

const TODAY = '2026-03-03'
const AT = '2026-03-03T12:00:00.000Z'

// One habit on the dashboard: only its id and name matter here.
const PLAN = { startLimit: 6, goal: 0, stepBy: 1, stepEveryDays: 7 }
const HABIT = { id: 'aaaa0001', name: 'Habit A', aliases: [], plan: PLAN, planStart: TODAY }
const MORE = { benefits: [], freshAi: false, wakeStart: 420, wakeEnd: 1380, presets: [] }
const UNITS = { amountUnit: null, limitBy: 'uses' } as const
const STATE = { phase: 'stepping', limit: 4, nextLimit: 3, measuringDay: null } as const
const NUMBERS = { today: TODAY, count: 1, waited: 0, sameTimeYesterday: 0, avg7: 3, prevAvg7: 4 }
const LAST = { lastAt: AT, minutesSinceLast: 90, usualGapMinutes: null, pacing: null, total: 1 }
const WORDS = { verdict: 'cutting-down', reason: 'Down.', streakDays: 2 } as const
const status = {
  ...{ habitId: HABIT.id, name: HABIT.name, ...NUMBERS, ...LAST, ...WORDS, ...UNITS },
  ...{ plan: { ...STATE, held: false, nextStepOn: TODAY }, benefits: { earned: [], ahead: [] } },
}
const board = () => ({
  today: TODAY,
  habits: [{ habit: { ...HABIT, ...MORE, ...UNITS }, status, last14: [1, 2, 1] }],
  updatedAt: new Date().toISOString(),
})

type Item = z.input<typeof EvidenceItem>
const SOURCE = { title: 'Example Study A', year: 2020, url: 'https://example.org/paper-a' }
const finding = (id: number, statusOf: Item['status']): Item => ({
  ...{ id, habitId: HABIT.id, claim: `Example claim ${String(id)}.`, fromMinutes: 60 },
  ...{ toMinutes: 240, kind: 'mental', topic: 'benefit', strength: 'moderate', source: SOURCE },
  ...{ status: statusOf, createdAt: AT, reviewedAt: statusOf === 'proposed' ? null : AT },
})

function show(mock: MockCore) {
  client = mock.client({ plugin: 'quit-that' })
  render(
    <CoreProvider client={client}>
      <Widget />
    </CoreProvider>,
  )
}

const openSettings = async () => {
  await userEvent.click(await screen.findByRole('button', { name: /^Habit A: / }))
  await userEvent.click(screen.getByRole('button', { name: 'Settings for Habit A' }))
  return await screen.findByRole('region', { name: 'Research' })
}

describe('research in the widget', () => {
  it('reviews: approves and rejects a proposal, shows its source link, and folds the rest', async () => {
    // A file's text that looks like markup, and a link that isn't https, stay plain text.
    const odd = { title: '<img src=x onerror=alert(1)>', year: 2021, url: 'javascript:alert(1)' }
    let items = [finding(1, 'proposed'), finding(2, 'proposed'), finding(3, 'approved')]
    items.push({ ...finding(4, 'rejected'), source: odd })
    const reviewed: { id: number; status: string }[] = []
    show(
      new MockCore()
        .handle(dashboard, board)
        .handle(evidence, () => ({ habitId: HABIT.id, items }))
        .handle(reviewEvidence, (input) => {
          reviewed.push(input)
          const done = { ...finding(input.id, input.status), reviewedAt: AT }
          items = items.map((i) => (i.id === input.id ? done : i))
          return done
        }),
    )
    const research = await openSettings()
    const one = await within(research).findByRole('listitem', { name: 'Example claim 1.' })
    const link = within(one).getByRole('link', { name: 'Example Study A (2020)' })
    expect(link.getAttribute('href')).toBe('https://example.org/paper-a')
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toBe('noreferrer noopener')
    expect(within(one).getByText(/^1h to 4h after the last one · mental benefit/)).toBeTruthy()

    await userEvent.click(within(one).getByRole('button', { name: 'Approve' }))
    const two = within(research).getByRole('listitem', { name: 'Example claim 2.' })
    await userEvent.click(within(two).getByRole('button', { name: 'Reject' }))
    expect(reviewed).toEqual([
      { id: 1, status: 'approved' },
      { id: 2, status: 'rejected' },
    ])
    // Both leave "to review" for the folds, each with the opposite button only.
    const folded = (await within(research).findByText('Approved (2)')).closest('details')
    if (folded === null) throw new Error('no fold')
    const three = within(folded).getByRole('listitem', { name: 'Example claim 1.' })
    expect(within(three).queryByRole('button', { name: 'Approve' })).toBeNull()
    expect(within(three).getByRole('button', { name: 'Reject' })).toBeTruthy()
    expect(within(research).getByText('Rejected (2)')).toBeTruthy()
    expect(within(research).queryByText(/^To review/)).toBeNull()
    const four = within(research).getByRole('listitem', { name: 'Example claim 4.' })
    expect(within(four).getByText(`${odd.title} (2021)`)).toBeTruthy()
    expect(within(four).queryByRole('link')).toBeNull()
  })

  it('imports a research file: sends its items, says what happened, and lists the new proposal', async () => {
    let items: Item[] = []
    const sent: unknown[][] = []
    show(
      new MockCore()
        .handle(dashboard, board)
        .handle(evidence, () => ({ habitId: HABIT.id, items }))
        .handle(importEvidence, (input) => {
          sent.push(input.items)
          items = [finding(5, 'proposed')]
          return { added: 1, skipped: 1, refused: [{ index: 2, reason: 'not https' }] }
        }),
    )
    const research = await openSettings()
    const file = { items: [{ claim: 'Example claim 5.' }, { claim: 'Example claim 6.' }, {}] }
    const picked = new File([JSON.stringify(file)], 'research.json', { type: 'application/json' })
    await userEvent.upload(within(research).getByLabelText(/Import a research file/), picked)

    expect(await within(research).findByRole('status')).toHaveProperty(
      'textContent',
      'Added 1, skipped 1 (already there), refused 1.',
    )
    expect(within(research).getByText('Item 3: not https')).toBeTruthy()
    expect(sent).toEqual([file.items])
    expect(await within(research).findByRole('listitem', { name: 'Example claim 5.' })).toBeTruthy()
  })

  it('refuses a file that is not JSON, or has no items, and sends nothing', async () => {
    let calls = 0
    show(
      new MockCore()
        .handle(dashboard, board)
        .handle(evidence, () => ({ habitId: HABIT.id, items: [] }))
        .handle(importEvidence, () => {
          calls += 1
          return { added: 0, skipped: 0, refused: [] }
        }),
    )
    const research = await openSettings()
    const input = within(research).getByLabelText(/Import a research file/)
    const json = (text: string) => new File([text], 'research.json', { type: 'application/json' })
    await userEvent.upload(input, json('not json at all'))
    expect(await within(research).findByText("That file isn't JSON.")).toBeTruthy()
    await userEvent.upload(input, json('{ "items": [] }'))
    expect(await within(research).findByText('That file has no items.')).toBeTruthy()
    expect(calls).toBe(0)
  })

  it('says when nothing is imported yet', async () => {
    show(
      new MockCore()
        .handle(dashboard, board)
        .handle(evidence, () => ({ habitId: HABIT.id, items: [] })),
    )
    const research = await openSettings()
    expect(await within(research).findByText('No research imported yet.')).toBeTruthy()
  })

  it('shows the approved finding in the check-in, with its strength and source link', async () => {
    const pick = { id: 3, claim: 'Example claim 3.', kind: 'mental', strength: 'strong' } as const
    show(
      new MockCore().handle(dashboard, board).handle(checkIn, () => ({
        ...status,
        evidence: { ...pick, source: SOURCE, inMinutes: 30 },
        checkInId: 'ci-1',
        freshAi: false,
      })),
    )
    await userEvent.click(await screen.findByRole('button', { name: /^Habit A: / }))
    await userEvent.click(screen.getByRole('button', { name: 'I want one' }))
    const line = await screen.findByTestId('check-in-evidence')
    expect(within(line).getByText('In 30 min: Example claim 3.')).toBeTruthy()
    expect(within(line).getByText(/^Strong evidence:/)).toBeTruthy()
    const link = within(line).getByRole('link', { name: 'Example Study A (2020)' })
    expect(link.getAttribute('href')).toBe('https://example.org/paper-a')
  })

  it('shows the inspiring line when no finding fits, and the finding over it (#446)', async () => {
    const pick = { id: 3, claim: 'Example claim 3.', kind: 'mental', strength: 'strong' } as const
    const inspiration = { id: 'streak', text: '2 days in a row at or under your limit.' }
    let withFinding = false
    show(
      new MockCore().handle(dashboard, board).handle(checkIn, () => ({
        ...status,
        evidence: withFinding ? { ...pick, source: SOURCE, inMinutes: 0 } : null,
        inspiration,
        checkInId: 'ci-1',
        freshAi: false,
      })),
    )
    await userEvent.click(await screen.findByRole('button', { name: /^Habit A: / }))
    await userEvent.click(screen.getByRole('button', { name: 'I want one' }))
    const line = await screen.findByTestId('check-in-inspiration')
    expect(within(line).getByText(inspiration.text)).toBeTruthy()

    withFinding = true
    await userEvent.click(screen.getByRole('button', { name: 'Close' }))
    await userEvent.click(screen.getByRole('button', { name: 'I want one' }))
    expect(await screen.findByTestId('check-in-evidence')).toBeTruthy()
    expect(screen.queryByTestId('check-in-inspiration')).toBeNull()
  })
})
