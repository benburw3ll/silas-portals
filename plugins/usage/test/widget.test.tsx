// @vitest-environment jsdom
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { status, updated, type UsageStatus } from '../contract.ts'
import { formatCountdown, formatWhen } from '../ui/format.ts'
import UsageWidget from '../ui/index.tsx'

// A Monday noon, UTC.
const NOW = new Date('2026-11-02T12:00:00Z')
const at = (iso: string) => new Date(iso).toISOString()

const STATUS: UsageStatus = {
  at: NOW.toISOString(),
  codex: {
    fiveHour: { leftPct: 64, resetsAt: at('2026-11-02T14:30:00Z') },
    weekly: { leftPct: 0, resetsAt: at('2026-11-02T13:05:03Z') },
  },
  claude: {
    fiveHour: { leftPct: 91, resetsAt: at('2026-11-02T16:00:00Z') },
    weekly: { leftPct: 40, resetsAt: at('2026-11-06T09:00:00Z') },
    updatedAt: at('2026-11-02T04:00:00Z'),
    stale: true,
  },
  api: {
    leftPct: 88,
    today: 0.12,
    month: 1.84,
    total: 2.5,
    todayCalls: 3,
    caps: { dailyUsd: 1, monthlyUsd: 15, totalUsd: null, warnPct: 80 },
    blockedBy: null,
    near: null,
  },
}

let client: CoreClient | undefined
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
})
afterEach(() => {
  cleanup()
  client?.close()
  vi.useRealTimers()
})

function show(mock: MockCore) {
  client = mock.client({ plugin: 'usage' })
  render(
    <CoreProvider client={client}>
      <UsageWidget />
    </CoreProvider>,
  )
}

describe('the Usage widget', () => {
  it('shows each window as v0.1 does, in the owner’s time zone', async () => {
    const mock = new MockCore().handle(status, () => STATUS)
    show(mock)
    const codex = await screen.findByRole('region', { name: 'Codex' })
    await vi.waitFor(() => {
      expect(codex.textContent).toContain('64% left')
    })
    expect(codex.textContent).toContain('Resets 2:30 PM')
    // Used up and not yet reset: a countdown instead of the reset time.
    expect(codex.textContent).toContain('🔒 Unlocks in 1h 05m 03s')

    const claude = screen.getByRole('region', { name: 'Claude' })
    expect(claude.textContent).toContain('Resets 4:00 PM · stale')
    expect(claude.textContent).toContain('Resets Fri 9:00 AM · stale')

    const api = screen.getByRole('region', { name: 'Claude API' })
    expect(api.textContent).toContain('88% left')
    expect(api.textContent).toContain('AI budget (daily / monthly caps)')
    expect(api.textContent).toContain(
      '$0.120 today of $1.00 · $1.84 month of $15.00 · 3 calls today',
    )
  })

  it('follows the owner’s time zone and the live updates', async () => {
    const mock = new MockCore().handle(status, () => STATUS)
    mock.owner = { ...mock.owner, timeZone: 'Asia/Tokyo' }
    show(mock)
    const codex = await screen.findByRole('region', { name: 'Codex' })
    // 14:30 UTC is 23:30 in Tokyo, the same day there.
    await vi.waitFor(() => {
      expect(codex.textContent).toContain('Resets 11:30 PM')
    })

    const api = screen.getByRole('region', { name: 'Claude API' })
    act(() => {
      mock.emit(updated, {
        ...STATUS,
        at: new Date(NOW.getTime() + 30_000).toISOString(),
        api: { ...STATUS.api, leftPct: 15, today: 0.85, near: 'daily' },
      })
    })
    await vi.waitFor(() => {
      expect(api.textContent).toContain('⚠ Past 80% of the daily cap · $0.850 today of $1.00')
    })
    act(() => {
      mock.emit(updated, {
        ...STATUS,
        at: new Date(NOW.getTime() + 60_000).toISOString(),
        api: { ...STATUS.api, leftPct: 0, today: 1, blockedBy: 'daily' },
      })
    })
    await vi.waitFor(() => {
      expect(api.textContent).toContain('🔒 Daily AI cap reached · resets at midnight')
    })
  })

  it('says when there is no data yet', async () => {
    const mock = new MockCore().handle(status, () => ({
      ...STATUS,
      codex: { fiveHour: null, weekly: null },
    }))
    show(mock)
    const codex = await screen.findByRole('region', { name: 'Codex' })
    await vi.waitFor(() => {
      expect(codex.textContent).toContain('No data yet')
    })
  })
})

describe('formatting', () => {
  it('words countdowns and times like v0.1', () => {
    expect(formatCountdown(3_903_000)).toBe('1h 05m 03s')
    expect(formatCountdown(2 * 86_400_000 + 4 * 3_600_000 + 7 * 60_000)).toBe('2d 4h 07m')
    expect(formatCountdown(-5)).toBe('0h 00m 00s')
    expect(formatWhen(new Date('2026-11-02T15:05:00Z'), NOW, 'UTC')).toBe('3:05 PM')
    expect(formatWhen(new Date('2026-11-03T15:05:00Z'), NOW, 'UTC')).toBe('Tue 3:05 PM')
  })
})
