// @vitest-environment jsdom
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { WidgetCompactContext } from '@silas/ui'
import { act, cleanup, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { status, updated, type UsageStatus } from '../contract.ts'
import { formatCountdown, formatWhen } from '../ui/format.ts'
import UsageWidget from '../ui/index.tsx'

const HERE = dirname(fileURLToPath(import.meta.url))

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

function show(mock: MockCore, compact = false) {
  client?.close()
  client = mock.client({ plugin: 'usage' })
  const widget = (
    <CoreProvider client={client}>
      <UsageWidget />
    </CoreProvider>
  )
  render(
    compact ? (
      <WidgetCompactContext.Provider
        value={{ setting: 'on', defaultOn: true, expanded: false, reducedMotion: true }}
      >
        {widget}
      </WidgetCompactContext.Provider>
    ) : (
      widget
    ),
  )
}

const bars = (block: HTMLElement) => block.querySelectorAll('[role="meter"]').length
const dot = (block: HTMLElement) =>
  block.querySelector<HTMLElement>('span[aria-hidden]')?.style.background ?? ''
const compactLine = () => document.querySelector('[data-wb-compact]')?.textContent ?? ''

describe('the Usage widget', () => {
  it('renders a block per account with two bars each, and the AI budget block', async () => {
    const mock = new MockCore().handle(status, () => STATUS)
    show(mock)
    const codex = await screen.findByRole('region', { name: 'Codex' })
    await vi.waitFor(() => {
      expect(codex.textContent).toContain('64% left')
    })
    expect(bars(codex)).toBe(2)
    // The dot takes the lower window's tone: Codex's weekly is used up, Claude's lowest is 40%.
    expect(dot(codex)).toContain('--wb-tone-bad')
    expect(codex.textContent).toContain('Resets at 2:30 PM')
    // Used up and not yet reset: a countdown instead of the reset time.
    expect(codex.textContent).toContain('Locked, unlocks in 1h 05m 03s')

    const claude = screen.getByRole('region', { name: 'Claude' })
    expect(bars(claude)).toBe(2)
    expect(dot(claude)).toContain('--wb-tone-warn')
    expect(claude.textContent).toContain('Resets at 4:00 PM')
    expect(claude.textContent).toContain('Resets Fri 9:00 AM')

    const api = screen.getByRole('region', { name: 'AI budget' })
    expect(bars(api)).toBe(1)
    expect(api.textContent).toContain('88% left')
    expect(api.textContent).toContain('Daily / monthly caps')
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
      expect(codex.textContent).toContain('Resets at 11:30 PM')
    })

    const api = screen.getByRole('region', { name: 'AI budget' })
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

describe('the Usage widget’s blocks and compact line (#364)', () => {
  it('puts a "Stale" chip on the Claude block only when its limits are stale', async () => {
    show(new MockCore().handle(status, () => STATUS))
    const claude = await screen.findByRole('region', { name: 'Claude' })
    await vi.waitFor(() => {
      expect(claude.textContent).toContain('Stale')
    })
    expect(screen.getByRole('region', { name: 'Codex' }).textContent).not.toContain('Stale')

    cleanup()
    show(
      new MockCore().handle(status, () => ({
        ...STATUS,
        claude: { ...STATUS.claude, stale: false },
      })),
    )
    const fresh = await screen.findByRole('region', { name: 'Claude' })
    await vi.waitFor(() => {
      expect(fresh.textContent).toContain('91% left')
    })
    expect(fresh.textContent).not.toContain('Stale')
  })

  it('folds to Claude’s 5-hour window left and its reset time', async () => {
    const fiveHour = { leftPct: 34, resetsAt: at('2026-11-02T22:15:00Z') }
    const mock = new MockCore().handle(status, () => ({
      ...STATUS,
      claude: { ...STATUS.claude, fiveHour },
    }))
    mock.owner = { ...mock.owner, timeZone: 'UTC' }
    show(mock, true)
    await vi.waitFor(() => {
      expect(compactLine()).toContain('34%')
    })
    expect(compactLine()).toContain('Resets 10:15 PM')
  })

  it('folds to "--" and "No data yet" without Claude’s 5-hour window', async () => {
    show(
      new MockCore().handle(status, () => ({
        ...STATUS,
        claude: { ...STATUS.claude, fiveHour: null },
      })),
      true,
    )
    await vi.waitFor(() => {
      expect(compactLine()).toContain('No data yet')
    })
    expect(compactLine()).toContain('--')
  })

  it('has no hex colour string and no fixed width past the frame’s 340 px in its source', () => {
    // jsdom measures no layout, so the width check reads the source: nothing wider than the frame.
    const src = readFileSync(join(HERE, '../ui/index.tsx'), 'utf8')
    // A colour sits in a string; an issue number such as #295 in a comment does not.
    expect(src).not.toMatch(/['"`]#[0-9a-f]{3,8}\b/i)
    const widths = [...src.matchAll(/width[=:]\s*\{?\s*(\d+)/g)].map((m) => Number(m[1]))
    expect(widths).toContain(340)
    expect(Math.max(...widths)).toBe(340)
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
