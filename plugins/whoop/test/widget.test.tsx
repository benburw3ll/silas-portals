// @vitest-environment jsdom
// The WHOOP widget against a mock core, with synthetic data: the golden "typical" snapshot, and
// an invented "design" snapshot with the numbers the v1 screens show.
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockActionError, MockCore } from '@silas/sdk/testing'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import { addDays } from '../bedtimes.ts'
import { connect, Dashboard, dashboard, refresh, updated, type Data } from '../contract.ts'
import Widget, { compactLine, hoursText, recoveryTone, ROOMY, WIDTH } from '../ui/index.tsx'
import { normalized } from './golden/normalized.ts'

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const NOW = new Date('2026-03-10T15:00:00.000Z')
// jsdom replaces URL, which node:fs then refuses: read the fixture by path.
const HERE = dirname(fileURLToPath(import.meta.url))
const typical = (): Data => ({
  ...(normalized(
    JSON.parse(readFileSync(join(HERE, 'golden', 'typical.expected.json'), 'utf8')),
  ) as Data),
  updated_at: new Date(NOW.getTime() - 8 * 60_000).toISOString(),
})

/** Invented numbers in the design's shape: recovery 78, strain 12.4, 7h 42m of sleep. */
const RECOVERIES = [62, 45, 81, 31, null, 88, 78]
const design = (): Data => {
  const base = typical()
  return {
    ...base,
    updated_at: '2026-03-10T07:05:00.000Z',
    recovery: {
      ...base.recovery,
      score: 78,
      hrv_ms: 64,
      resting_hr: 50,
      spo2: 97,
      skin_temp_c: 33.1,
    },
    strain: { ...base.strain, day_strain: 12.4 },
    sleep: { ...base.sleep, performance_pct: 91, hours_slept: 7.7 },
    bedtime: { average: '23:42', nights: 7 },
    history: RECOVERIES.map((recovery, i) => ({
      date: `2026-03-0${String(i + 3)}`,
      weekday: ['Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun', 'Mon'][i] ?? 'Mon',
      cycle_id: recovery === null ? null : 2000 + i,
      recovery,
      strain: null,
      hrv_ms: null,
      resting_hr: null,
    })),
  }
}

function view(over: Partial<z.input<typeof Dashboard>> = {}): z.input<typeof Dashboard> {
  return { snapshot: typical(), source: 'core', connected: true, nights: [], ...over }
}

/** Invented nights ending on the 10th: 1:30 AM up to a week ago, 12:45 AM since. */
const nightsFor = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    date: addDays('2026-03-10', i + 1 - count),
    bedtime: count - i <= 7 ? '00:45' : '01:30',
  }))

function show(mock: MockCore) {
  client = mock.client({ plugin: 'whoop' })
  return render(
    <CoreProvider client={client}>
      <Widget />
    </CoreProvider>,
  )
}

/** A ResizeObserver that reports every box it watches as this wide, at once. */
function boxesAre(width: number) {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      readonly #report: ResizeObserverCallback
      constructor(report: ResizeObserverCallback) {
        this.#report = report
      }
      observe(): void {
        this.#report(
          [{ contentRect: { width } } as ResizeObserverEntry],
          this as unknown as ResizeObserver,
        )
      }
      disconnect(): void {
        // Nothing is watched for real.
      }
    },
  )
}

/** jsdom lays nothing out, so: no element asks for more width than the frame gives. */
function widest(root: HTMLElement): number {
  let max = 0
  for (const el of root.querySelectorAll<HTMLElement | SVGElement>('[style], svg')) {
    const w = el.getAttribute('width') ?? (el as HTMLElement).style.width
    const px = Number.parseFloat(w)
    if (Number.isFinite(px)) max = Math.max(max, px)
  }
  return max
}

describe('the WHOOP widget', () => {
  it('draws three dials over the 7 recovery bars, in the glass family', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    const { container } = show(new MockCore().handle(dashboard, () => view({ snapshot: design() })))

    const recovery = await screen.findByRole('meter', { name: 'Recovery' })
    expect(container.querySelector('[data-wb-family="glass"]')).not.toBeNull()
    expect(recovery.getAttribute('aria-valuenow')).toBe('78')
    expect(recovery.textContent).toContain('78%')
    expect(recovery.textContent).toContain('HRV 64 ms')
    expect(screen.getByRole('meter', { name: 'Strain' }).textContent).toContain('of 21')
    expect(screen.getByRole('meter', { name: 'Strain' }).textContent).toContain('12.4')
    expect(screen.getByRole('meter', { name: 'Sleep' }).textContent).toContain('7h 42m')
    // The owner's zone is UTC in MockCore.
    await screen.findByText('Synced at 7:05 AM')
    expect(screen.getByText('Recovery, last 7 days')).toBeTruthy()

    const chart = screen.getByRole('img', { name: 'Recovery over the last 7 days' })
    const bars = [...chart.querySelectorAll('rect')]
    // Six bars: the day with no cycle is an empty slot, its letter still there.
    expect(bars.map((b) => b.getAttribute('data-tone'))).toEqual([
      'warn',
      'warn',
      'good',
      'bad',
      'good',
      'good',
    ])
    const words = [...chart.querySelectorAll('text')].map((t) => t.textContent)
    expect(words).toEqual(
      expect.arrayContaining(['62', '45', '81', '31', '88', '78', 'T', 'W', 'F', 'S', 'M']),
    )
    expect(words.filter((w) => w.length === 1)).toHaveLength(7)
    // No strain line: strain is in its dial.
    expect(chart.querySelector('polyline')).toBeNull()
    expect(widest(container)).toBeLessThanOrEqual(WIDTH)
  })

  it('says the average bedtime under the dials, over the nights it has, or not at all', async () => {
    const bedtime = async (value: Data['bedtime']) => {
      cleanup()
      client?.close()
      const snapshot = { ...design(), bedtime: value }
      show(new MockCore().handle(dashboard, () => view({ snapshot })))
      await screen.findByRole('group', { name: 'Today' })
      return screen.queryByRole('group', { name: 'Average bedtime' })?.textContent ?? null
    }
    expect(await bedtime({ average: '23:42', nights: 7 })).toBe(
      'Average bedtime11:42 PMlast 7 nights',
    )
    expect(await bedtime({ average: '00:05', nights: 5 })).toBe(
      'Average bedtime12:05 AMlast 5 nights',
    )
    expect(await bedtime({ average: null, nights: 0 })).toBeNull()
    // A snapshot stored before the average was added.
    expect(await bedtime(undefined)).toBeNull()
  })

  it('draws the bedtime trend beside the recovery bars, and says how the week moved', async () => {
    boxesAre(615)
    const snapshot = { ...design(), bedtime: { average: '00:45', nights: 7 } }
    show(new MockCore().handle(dashboard, () => view({ snapshot, nights: nightsFor(40) })))
    const chart = await screen.findByRole('img', {
      name: 'Bedtime over the last 6 weeks: the 7-night average went from 1:30 AM to 12:45 AM',
    })
    expect(screen.getByRole('group', { name: 'Average bedtime' }).textContent).toContain(
      '45m earlier than the week before',
    )
    expect(chart.querySelectorAll('[data-night]')).toHaveLength(40)
    expect(chart.querySelectorAll('polyline')).toHaveLength(1)
    // Earlier is higher: the newest night's dot sits above the first's.
    const at = (day: string) =>
      Number(chart.querySelector(`[data-night="${day}"]`)?.getAttribute('cy'))
    expect(at('2026-03-10')).toBeLessThan(at('2026-02-10'))
    expect(chart.querySelector('title')?.textContent).toMatch(/asleep 1:30 AM, 7-night average/)

    // A week or less has nothing to compare, and two nights no line: no chart, no words for it.
    cleanup()
    client?.close()
    show(new MockCore().handle(dashboard, () => view({ snapshot, nights: nightsFor(2) })))
    const average = await screen.findByRole('group', { name: 'Average bedtime' })
    expect(average.textContent).not.toContain('week before')
    expect(screen.queryByRole('img', { name: /^Bedtime/ })).toBeNull()
  })

  it('sets the dials in three equal columns, each centred, over bars as wide as the row', async () => {
    // The pane's row at the compact width: 380 less its 20 px sides.
    boxesAre(340)
    show(new MockCore().handle(dashboard, () => view({ snapshot: design() })))
    const row = await screen.findByRole('group', { name: 'Today' })
    // A grid of three that never wraps, at 380 px as at the pane's 655.
    expect(row.style.display).toBe('grid')
    expect(row.style.gridTemplateColumns).toBe('repeat(3, minmax(0, 1fr))')
    expect(row.style.justifyItems).toBe('center')
    expect(row.style.flexWrap).toBe('')
    expect(
      within(row)
        .getAllByRole('meter')
        .map((m) => m.getAttribute('aria-label')),
    ).toEqual(['Recovery', 'Strain', 'Sleep'])

    // The bars draw at the measured row: a wider pane spreads them to its edges.
    cleanup()
    boxesAre(615)
    show(new MockCore().handle(dashboard, () => view({ snapshot: design() })))
    const chart = await screen.findByRole('img', { name: 'Recovery over the last 7 days' })
    expect(chart.getAttribute('width')).toBe('615')
    const centres = [...chart.querySelectorAll('rect')].map(
      (r) => Number(r.getAttribute('x')) + Number(r.getAttribute('width')) / 2,
    )
    // Seven slots of 615 / 7: the last day's bar centred in the last slot.
    expect(centres.at(-1)).toBeCloseTo(615 - 615 / 14, 5)
  })

  it('in the pane, shows everything with no press: More as stat tiles, under taller bars', async () => {
    // The pane's content: 655 less its 20 px sides. No Expand and no grown console needed.
    boxesAre(615)
    const { container } = show(new MockCore().handle(dashboard, () => view({ snapshot: design() })))
    const more = await screen.findByRole('region', { name: 'More' })
    expect(container.querySelector('details')).toBeNull()
    const tile = (name: string) => within(more).getByRole('region', { name }).textContent
    expect(tile('Resting HR')).toBe('Resting HR50bpm')
    expect(tile('HRV')).toBe('HRV64ms')
    expect(tile('SpO2')).toBe('SpO297%')
    expect(tile('Skin temp')).toBe('Skin temp33.1°C')
    expect(tile('Sleep performance')).toBe('Sleep performance91%')
    expect(within(more).getAllByRole('region')).toHaveLength(8)
    expect(within(more).getByRole('button', { name: 'Refresh now' })).toBeTruthy()
    const chart = screen.getByRole('img', { name: 'Recovery over the last 7 days' })
    expect(Number(chart.getAttribute('height'))).toBe(150)
  })

  it('shows skin temperature in °F when that is the owner’s unit', async () => {
    boxesAre(615)
    const mock = new MockCore().handle(dashboard, () => view({ snapshot: design() }))
    mock.owner = { ...mock.owner, units: { ...mock.owner.units, temperature: 'f' } }
    show(mock)
    const more = await screen.findByRole('region', { name: 'More' })
    await waitFor(() => {
      expect(within(more).getByRole('region', { name: 'Skin temp' }).textContent).toBe(
        'Skin temp91.6°F',
      )
    })
    cleanup()
    client?.close()
    // Folded in a narrow body too.
    boxesAre(390)
    show(mock)
    const folded = (await screen.findByText('More')).closest('details')
    await waitFor(() => {
      expect(folded?.textContent).toContain('Skin 91.6°F')
    })
  })

  it('a narrow body folds resting heart rate, SpO2, skin and Refresh now under More', async () => {
    // A kept body on a small screen: two columns of a 640 px console, about 390 px inside.
    boxesAre(390)
    expect(390).toBeLessThan(ROOMY)
    show(new MockCore().handle(dashboard, () => view({ snapshot: design() })))
    const more = (await screen.findByText('More')).closest('details')
    expect(more).not.toBeNull()
    expect(more?.open).toBe(false)
    expect(more?.textContent).toContain('RHR 50 bpm · SpO2 97% · Skin 33.1°C')
    expect(more?.querySelector('button')?.textContent).toBe('Refresh now')
    expect(screen.queryByRole('region', { name: 'More' })).toBeNull()
    const chart = screen.getByRole('img', { name: 'Recovery over the last 7 days' })
    expect(Number(chart.getAttribute('height'))).toBe(86)
  })

  it('keeps showing the last good data while WHOOP is down', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    const snapshot = {
      status: 'error' as const,
      error: 'WHOOP answered 503 for /v2/recovery',
      error_at: NOW.toISOString(),
      last_good: typical(),
    }
    show(new MockCore().handle(dashboard, () => view({ snapshot })))
    await screen.findByText('● Offline: last data 8 min ago')
    expect(screen.getByRole('meter', { name: 'Recovery' }).textContent).toContain('67%')
    // The latest cycle is still being scored: no strain yet.
    expect(screen.getByRole('meter', { name: 'Strain' }).textContent).toContain('--')
  })

  it('offers to connect in the body, within the width, and says what the sign-in did', async () => {
    let calls = 0
    const mock = new MockCore()
      .handle(dashboard, () => view({ snapshot: null, connected: false, source: null }))
      .handle(connect, () => {
        calls++
        return { connected: true, message: 'WHOOP is connected.' }
      })
    const { container } = show(mock)
    await userEvent.click(await screen.findByRole('button', { name: 'Connect WHOOP' }))
    await screen.findByText('WHOOP is connected.')
    expect(calls).toBe(1)
    // One set-up state (#1496): a plain "Not connected" over the card, which says the rest, and
    // the card's words at the body's small text.
    const line = screen.getByText('Not connected')
    expect(line.closest('[style*="color"]')).toBeNull()
    expect(
      screen.getByText('Sign in to WHOOP to see recovery, strain and sleep here.').style.fontSize,
    ).toBe('12px')
    expect(screen.queryByRole('meter')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Refresh now' })).toBeNull()
    expect(widest(container)).toBeLessThanOrEqual(WIDTH)
  })

  it('says why the first read failed, with no Loading… left, and why a refresh failed (#1496)', async () => {
    show(
      new MockCore().handle(dashboard, () => {
        throw new MockActionError('example_refused', 'The dashboard could not be read.', 409)
      }),
    )
    const failed = await screen.findByRole('alert')
    expect(failed.textContent).toBe('The dashboard could not be read.')
    expect(failed.style.color).toBe('var(--wb-tone-bad)')
    expect(screen.queryByText('Loading…')).toBeNull()
    cleanup()
    client?.close()
    show(
      new MockCore()
        .handle(dashboard, () => view())
        .handle(refresh, () => {
          throw new MockActionError('example_refused', 'WHOOP answered 503.', 409)
        }),
    )
    await userEvent.click(await screen.findByText('More'))
    await userEvent.click(await screen.findByRole('button', { name: 'Refresh now' }))
    expect((await screen.findByRole('alert')).textContent).toBe(
      "Couldn't refresh: WHOOP answered 503.",
    )
  })

  it('asks for a new sign-in when the login expired', async () => {
    const snapshot = {
      status: 'reauth_needed' as const,
      error: 'WHOOP refused the token request (400, invalid_grant)',
      error_at: NOW.toISOString(),
      last_good: typical(),
    }
    show(new MockCore().handle(dashboard, () => view({ snapshot, connected: false })))
    await screen.findByText('● Login expired: reconnect')
    expect(screen.getByRole('button', { name: 'Connect WHOOP' })).toBeTruthy()
  })

  it('refreshes on demand, and again when the snapshot changes', async () => {
    let dashCalls = 0
    let refreshes = 0
    const mock = new MockCore()
      .handle(dashboard, () => {
        dashCalls++
        return view()
      })
      .handle(refresh, () => {
        refreshes++
        return view()
      })
    show(mock)
    await userEvent.click(await screen.findByText('More'))
    await userEvent.click(await screen.findByRole('button', { name: 'Refresh now' }))
    expect(refreshes).toBe(1)
    const before = dashCalls
    act(() => {
      mock.emit(updated, { at: NOW.toISOString(), status: 'ok' })
    })
    await vi.waitFor(() => {
      expect(dashCalls).toBeGreaterThan(before)
    })
  })
})

describe('helpers', () => {
  it('names strain and sleep in the compact line (#1442)', () => {
    const line = compactLine(Dashboard.parse(view({ snapshot: design() })), false)
    expect(line).toEqual({ value: '78%', state: 'Strain 12.4 · Sleep 7h 42m', tone: 'good' })
  })

  it.each([
    [7.7, '7h 42m'],
    [7.12, '7h 07m'],
    [6.999, '7h 00m'],
    [null, '--'],
  ])('hoursText(%s) is %j', (hours, text) => {
    expect(hoursText(hours)).toBe(text)
  })

  it.each([
    [67, 'good'],
    [66, 'warn'],
    [34, 'warn'],
    [33, 'bad'],
    [null, 'neutral'],
  ] as const)('recovery %s is %s', (score, tone) => {
    expect(recoveryTone(score)).toBe(tone)
  })
})
