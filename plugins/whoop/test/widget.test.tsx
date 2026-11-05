// @vitest-environment jsdom
// The WHOOP widget against a mock core, with synthetic data: the golden "typical" snapshot.
import { act, cleanup, render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { CoreClient } from '@widgetbutler/sdk/client'
import { CoreProvider } from '@widgetbutler/sdk/react'
import { MockCore } from '@widgetbutler/sdk/testing'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import { connect, dashboard, refresh, updated, type Dashboard, type Data } from '../contract.ts'
import { normalizeLegacy } from '../server/snapshot.ts'
import Widget, { hoursText, recoveryTone } from '../ui/index.tsx'

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
  vi.useRealTimers()
})

const NOW = new Date('2026-03-10T15:00:00.000Z')
// jsdom replaces URL, which node:fs then refuses: read the fixture by path.
const HERE = dirname(fileURLToPath(import.meta.url))
const typical = (): Data => ({
  ...(normalizeLegacy(
    JSON.parse(readFileSync(join(HERE, 'golden', 'typical.expected.json'), 'utf8')),
  ) as Data),
  updated_at: new Date(NOW.getTime() - 8 * 60_000).toISOString(),
})

function view(over: Partial<z.input<typeof Dashboard>> = {}): z.input<typeof Dashboard> {
  return { mode: 'write', snapshot: typical(), source: 'core', connected: true, ...over }
}

function show(mock: MockCore) {
  client = mock.client({ plugin: 'whoop' })
  render(
    <CoreProvider client={client}>
      <Widget />
    </CoreProvider>,
  )
}

describe('the WHOOP widget', () => {
  it('shows the dials, the info line and the last 7 days', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    show(new MockCore().handle(dashboard, () => view()))

    const recovery = await screen.findByRole('meter', { name: 'Recovery' })
    expect(recovery.getAttribute('aria-valuenow')).toBe('67')
    expect(recovery.textContent).toContain('67%')
    expect(recovery.textContent).toContain('green')
    // The latest cycle is still being scored: no strain yet.
    expect(screen.getByRole('meter', { name: 'Strain' }).textContent).toContain('--')
    expect(screen.getByRole('meter', { name: 'Sleep' }).textContent).toContain('7:07 h')
    expect(screen.getByText(/HRV 62 ms · RHR 52 bpm · SpO2 96% · Skin 33\.5°C/)).toBeTruthy()
    expect(screen.getByText('✓ Updated 8 min ago')).toBeTruthy()

    const chart = screen.getByRole('img', { name: 'Recovery and strain over the last 7 days' })
    // Four recoveries and four strains: two days had no cycle, one cycle had no recovery,
    // and today's cycle is still being scored.
    expect(chart.querySelectorAll('rect')).toHaveLength(4)
    expect(chart.querySelectorAll('circle')).toHaveLength(4)
    expect([...chart.querySelectorAll('rect title')].map((t) => t.textContent)).toContain(
      'Sun 2026-03-08: recovery 34%, strain 12.2',
    )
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
  })

  it('offers to connect, and says what the sign-in did', async () => {
    let calls = 0
    const mock = new MockCore()
      .handle(dashboard, () => view({ snapshot: null, connected: false, source: null }))
      .handle(connect, () => {
        calls++
        return { connected: true, message: 'WHOOP is connected.' }
      })
    show(mock)
    await userEvent.click(await screen.findByRole('button', { name: 'Connect WHOOP' }))
    await screen.findByText('WHOOP is connected.')
    expect(calls).toBe(1)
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

  it('in shadow mode shows v0.1’s data, with no Connect or Refresh', async () => {
    show(new MockCore().handle(dashboard, () => view({ mode: 'shadow', source: 'v0.1' })))
    await screen.findByText("Showing v0.1's data until the cutover.")
    expect(screen.queryByRole('button')).toBeNull()

    cleanup()
    client?.close()
    show(
      new MockCore().handle(dashboard, () =>
        view({
          mode: 'shadow',
          connected: false,
          snapshot: { status: 'not_connected', updated_at: NOW.toISOString() },
        }),
      ),
    )
    await screen.findByText('v0.1 signs in to WHOOP until this widget is cut over.')
    expect(screen.queryByRole('button')).toBeNull()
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
  it.each([
    [7.12, '7:07 h'],
    [6.999, '7:00 h'],
    [null, ''],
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
