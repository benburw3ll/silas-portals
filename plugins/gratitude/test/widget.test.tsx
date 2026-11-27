// @vitest-environment jsdom
// The Gratitude widget against a mock core, with synthetic entries (#363's body).
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { afterEach, describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { add, pastDay, reflect, today } from '../contract.ts'
import Widget from '../ui/index.tsx'

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
})

type Today = z.input<(typeof today)['output']>
const REFLECTION = {
  date: '2026-01-02',
  savedAt: '2026-01-02T22:00:00.000Z',
  count: 4,
  reflection: {
    headline: 'Steady.',
    going_for_you: ['Example strength'],
    patterns_to_be_proud_of: ['Finishing'],
    suggestions: ['Keep going'],
  },
}
const PROMPTS: [string, string, string] = [
  'Prompt one for Zorbulon…',
  'Prompt two…',
  'Prompt three…',
]
function data(overrides: Partial<Today> = {}): Today {
  return {
    today: '2026-01-02',
    nextDayAt: new Date(Date.now() + 3 * 3_600_000 + 5 * 60_000).toISOString(),
    slots: ['Zorbulon fixed the kettle', null, null],
    prompts: PROMPTS,
    promptsForToday: true,
    tracker: { lists: 3, things: 4, full: 0, streak: 23 },
    reflection: null,
    updatedAt: new Date().toISOString(),
    ...overrides,
  }
}

/** The frame's subtitle as one line: its numbers sit in their own spans, in the number face. */
const subtitle = (text: string) => (_: string, el: Element | null) =>
  el?.tagName === 'P' && el.textContent === text

function show(mock: MockCore) {
  client = mock.client({ plugin: 'gratitude' })
  return render(
    <CoreProvider client={client}>
      <Widget />
    </CoreProvider>,
  )
}

describe('the Gratitude widget', () => {
  it('renders three prompt blocks, one answer as text and two inputs, and saves by number', async () => {
    const mock = new MockCore()
      .handle(today, () => data())
      .handle(add, ({ text, number }) => ({
        saved: { date: '2026-01-02', number: number ?? 2, text },
      }))
    show(mock)
    const blocks = await screen.findAllByRole('region', { name: /^Prompt \d$/ })
    expect(blocks).toHaveLength(3)
    const first = screen.getByRole('region', { name: 'Prompt 1' })
    expect(within(first).getByText('Zorbulon fixed the kettle')).toBeTruthy()
    expect(within(first).queryByRole('textbox')).toBeNull()
    expect(screen.getAllByRole('textbox')).toHaveLength(2)
    expect(screen.getByLabelText<HTMLInputElement>('Entry 2').placeholder).toBe('Your answer')
    expect(screen.getByText('Prompt two…')).toBeTruthy()
    expect(screen.getByText('Prompt three…')).toBeTruthy()
    const sub = screen.getByText(subtitle('Friday · 1 of 3 today'))
    // Every number in a body is in the number face (desktop-console.md, section 3).
    expect([...sub.querySelectorAll('span')].map((n) => n.textContent)).toEqual(['1', '3'])
    expect(screen.getByRole('heading', { name: 'Gratitude' })).toBeTruthy()
    // The left rule: good once answered, info while open.
    expect(first.style.borderLeft).toContain('--wb-tone-good')
    expect(screen.getByRole('region', { name: 'Prompt 2' }).style.borderLeft).toContain(
      '--wb-tone-info',
    )

    await userEvent.type(screen.getByLabelText('Entry 2'), 'An invented good thing')
    await userEvent.click(screen.getByRole('button', { name: 'Save entry 2' }))
    expect(mock.calls.filter((c) => c.action === 'gratitude.add')).toEqual([
      { action: 'gratitude.add', input: { text: 'An invented good thing', number: 2 } },
    ])
  })

  it('keeps the three blocks once the day is done, with a still title and a streak chip', async () => {
    const mock = new MockCore()
      .handle(today, () => data({ slots: ['Alpha', 'Beta', 'Gamma'] }))
      .handle(reflect, () => REFLECTION)
    const { container } = show(mock)
    await screen.findByText(subtitle('Friday · 3 of 3 today'))
    expect(screen.getAllByRole('region', { name: /^Prompt \d$/ })).toHaveLength(3)
    expect(container.querySelectorAll('[data-answered]')).toHaveLength(3)
    expect(screen.getByRole('heading', { name: 'Gratitude' })).toBeTruthy()
    expect(screen.queryByText(/Done for today/)).toBeNull()
    // The streak is a Chip in the header: its text with a good-toned dot beside it.
    const chip = screen.getByText('23 days').parentElement
    expect(chip?.querySelector<HTMLElement>('[aria-hidden]')?.style.background).toBe(
      'var(--wb-tone-good)',
    )
    // The day's third entry still starts the once-a-day reflection by itself.
    await screen.findByRole('button', { name: 'Reflect on my journey' })
    expect(mock.calls.filter((c) => c.action === 'gratitude.reflect')).toHaveLength(1)
  })

  it('has one primary button, Reflect, and the ✓ buttons are default ones', async () => {
    const { container } = show(new MockCore().handle(today, () => data()))
    const reflectButton = await screen.findByRole('button', { name: 'Reflect on my journey' })
    const save = screen.getByRole('button', { name: 'Save entry 2' })
    // The primary look is Button's extra class: only Reflect has it, the ✓ buttons don't.
    expect(reflectButton.className).not.toBe(save.className)
    expect(reflectButton.className.startsWith(save.className)).toBe(true)
    expect(container.querySelectorAll(`button[class="${reflectButton.className}"]`)).toHaveLength(1)
  })

  it('draws Reflect as a button of its own size, at the left under the prompts (#1303)', async () => {
    show(new MockCore().handle(today, () => data()))
    const reflectButton = await screen.findByRole('button', { name: 'Reflect on my journey' })
    // Not stretched across the body: no width of its own, and a plain block holds it at the left.
    expect(reflectButton.style.width).toBe('')
    const holder = reflectButton.parentElement
    expect(holder?.tagName).toBe('DIV')
    expect(holder?.style.display).toBe('')
    expect(holder?.style.justifyContent).toBe('')
    expect(holder?.style.textAlign).toBe('')
    // Under the last prompt.
    const last = screen.getByRole('region', { name: 'Prompt 3' })
    expect(last.compareDocumentPosition(reflectButton)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  })

  it('rewrites a saved entry as a correction, and Escape leaves it as it was', async () => {
    const mock = new MockCore()
      .handle(today, () => data())
      .handle(add, ({ text, number }) => ({
        saved: { date: '2026-01-02', number: number ?? 1, text },
      }))
    show(mock)
    await userEvent.click(await screen.findByRole('button', { name: /^Entry 1: / }))
    expect(screen.getByLabelText<HTMLInputElement>('Entry 1').value).toBe(
      'Zorbulon fixed the kettle',
    )
    await userEvent.keyboard('{Escape}')
    await userEvent.click(screen.getByRole('button', { name: /^Entry 1: / }))
    await userEvent.type(screen.getByLabelText('Entry 1'), ' again')
    await userEvent.click(screen.getByRole('button', { name: 'Save entry 1' }))
    expect(mock.calls.filter((c) => c.action === 'gratitude.add')).toEqual([
      { action: 'gratitude.add', input: { text: 'Zorbulon fixed the kettle again', number: 1 } },
    ])
  })

  it('holds Reflect and the streak chip back before the first entry (#836)', async () => {
    const mock = new MockCore().handle(today, () =>
      data({ slots: [null, null, null], tracker: { lists: 0, things: 0, full: 0, streak: 0 } }),
    )
    show(mock)
    const reflectButton = await screen.findByRole('button', {
      name: 'Reflect after your first entry',
    })
    expect((reflectButton as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByText('0 days')).toBeNull()
  })

  it('wraps long answers instead of widening the 340 px column', async () => {
    const long = 'Zorbulon'.repeat(40)
    const { container } = show(
      new MockCore().handle(today, () => data({ slots: [long, null, null] })),
    )
    const answer = await screen.findByRole('button', { name: new RegExp(`^Entry 1: ${long}`) })
    // jsdom has no layout, so the check is the styles: the answer wraps anywhere, and nothing
    // sets a fixed width wider than the frame's 340 px.
    expect(answer.style.overflowWrap).toBe('anywhere')
    for (const el of container.querySelectorAll<HTMLElement>('[style]')) {
      const w = Number.parseFloat(el.style.width)
      if (!Number.isNaN(w) && el.style.width.endsWith('px')) expect(w).toBeLessThanOrEqual(340)
    }
  })

  it('folds the tracker, a day from the past and the countdown under More, and opens the reflection', async () => {
    const mock = new MockCore()
      .handle(today, () => data({ reflection: REFLECTION }))
      .handle(pastDay, () => ({
        day: {
          date: '2025-12-31',
          items: [{ date: '2025-12-31', number: 1, text: 'An invented quiet evening' }],
        },
      }))
    mock.owner = { ...mock.owner, timeZone: 'Asia/Tokyo' }
    show(mock)
    await userEvent.click(await screen.findByRole('button', { name: 'Your reflection is ready' }))
    const reflection = screen.getByRole('region', { name: 'Your reflection' })
    expect(reflection.textContent).toContain('Steady.')
    // When it was saved, on the owner's clock: 22:00 UTC is the next morning there.
    await waitFor(() => {
      expect(reflection.textContent).toMatch(/Saved Sat, Jan 3, 7:00\sAM/)
    })
    const more = screen.getByText('More').closest('details')
    expect(more?.open).toBe(false)
    expect(more?.textContent).toMatch(/3 days · 4 entries · 0 full days/)
    expect(more?.textContent).toMatch(/New day in 3h 0[45]m/)
    await userEvent.click(screen.getByText('More'))
    await userEvent.click(screen.getByRole('button', { name: '📖 A day from the past' }))
    await screen.findByText('1. An invented quiet evening')
    expect(mock.calls.some((c) => c.action === 'gratitude.reflect')).toBe(false)
  })
})
