import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  lastLineContaining,
  readClaudeLimits,
  readCodexLimits,
  roundHalfEven,
} from '../server/limits.ts'

const NOW = new Date('2026-11-02T12:00:00Z')
const secs = (iso: string) => Date.parse(iso) / 1000
let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'wb-usage-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('roundHalfEven', () => {
  it('rounds halves to the even neighbour, like .NET and so v0.1', () => {
    expect([64.5, 65.5, 0.5, 1.5, 64.4, 64.6].map((x) => roundHalfEven(x))).toEqual([
      64, 66, 0, 2, 64, 65,
    ])
    // Exact halves only: like .NET it scales first, so 97.35 (really 97.3499…) is not a half.
    expect(roundHalfEven(97.25, 1)).toBe(97.2)
    expect(roundHalfEven(97.75, 1)).toBe(97.8)
  })
})

describe('readClaudeLimits', () => {
  const file = () => join(dir, 'claude-limits.json')

  it('reads both windows, and counts a window that has reset as unused', async () => {
    await writeFile(
      file(),
      JSON.stringify({
        five_hour: { used_percentage: 35.5, resets_at: secs('2026-11-02T14:30:00Z') },
        seven_day: { used_percentage: 80, resets_at: secs('2026-11-01T09:00:00Z') },
        updated_at: '2026-11-02T11:59:00Z',
        source: 'desktop-app',
      }),
    )
    await utimes(file(), NOW, new Date('2026-11-02T11:59:00Z'))
    expect(await readClaudeLimits(file(), NOW)).toEqual({
      fiveHour: { leftPct: 64, resetsAt: '2026-11-02T14:30:00.000Z' },
      weekly: { leftPct: 100, resetsAt: '2026-11-01T09:00:00.000Z' },
      updatedAt: '2026-11-02T11:59:00.000Z',
      stale: false,
    })
  })

  it('flags a file over 6 hours old, and tolerates a byte order mark and missing windows', async () => {
    await writeFile(file(), '﻿' + JSON.stringify({ five_hour: null }))
    await utimes(file(), NOW, new Date('2026-11-02T05:00:00Z'))
    expect(await readClaudeLimits(file(), NOW)).toMatchObject({
      fiveHour: null,
      weekly: null,
      stale: true,
    })
  })

  it('reports nothing for a missing or broken file', async () => {
    const none = { fiveHour: null, weekly: null, updatedAt: null, stale: false }
    expect(await readClaudeLimits(file(), NOW)).toEqual(none)
    await writeFile(file(), '{"five_hour":')
    expect(await readClaudeLimits(file(), NOW)).toEqual(none)
  })
})

describe('readCodexLimits', () => {
  const tokenCount = (used: [number, number], extra: object = {}) =>
    JSON.stringify({
      timestamp: '2026-11-02T11:00:00.000Z',
      type: 'event_msg',
      payload: {
        type: 'token_count',
        rate_limits: {
          primary: {
            used_percent: used[0],
            window_minutes: 300,
            resets_at: secs('2026-11-02T15:00:00Z'),
          },
          secondary: {
            used_percent: used[1],
            window_minutes: 10080,
            resets_at: secs('2026-11-06T09:00:00Z'),
          },
          ...extra,
        },
      },
    })
  const session = async (name: string, lines: string[], mtime: string) => {
    const path = join(dir, name)
    await mkdir(join(path, '..'), { recursive: true })
    await writeFile(path, lines.join('\n') + '\n')
    await utimes(path, NOW, new Date(mtime))
  }

  it('takes the last rate limits from the newest session that has them', async () => {
    await session('2026/11/01/old.jsonl', [tokenCount([90, 90])], '2026-11-01T10:00:00Z')
    await session(
      '2026/11/02/new.jsonl',
      [tokenCount([10, 20]), '{"type":"message","payload":{}}', tokenCount([36.5, 12.4])],
      '2026-11-02T11:00:00Z',
    )
    await session(
      '2026/11/02/newest.jsonl',
      ['{"type":"message","payload":{}}'],
      '2026-11-02T11:30:00Z',
    )
    await writeFile(join(dir, 'notes.txt'), tokenCount([1, 1]))
    expect(await readCodexLimits(dir, NOW)).toEqual({
      fiveHour: { leftPct: 64, resetsAt: '2026-11-02T15:00:00.000Z' },
      weekly: { leftPct: 88, resetsAt: '2026-11-06T09:00:00.000Z' },
    })
  })

  it('works out the reset from resets_in_seconds when there is no resets_at', async () => {
    const line = JSON.stringify({
      timestamp: '2026-11-02T11:00:00.000Z',
      payload: { rate_limits: { primary: { used_percent: 50, resets_in_seconds: 7200 } } },
    })
    await session('a.jsonl', [line], '2026-11-02T11:00:00Z')
    expect(await readCodexLimits(dir, NOW)).toEqual({
      fiveHour: { leftPct: 50, resetsAt: '2026-11-02T13:00:00.000Z' },
      weekly: null,
    })
  })

  it('skips an unreadable line to the next file, and finds nothing without logs', async () => {
    await session('bad.jsonl', ['{"primary":{ not json'], '2026-11-02T11:30:00Z')
    await session('good.jsonl', [tokenCount([0, 0])], '2026-11-02T11:00:00Z')
    expect((await readCodexLimits(dir, NOW)).fiveHour?.leftPct).toBe(100)
    expect(await readCodexLimits(join(dir, 'missing'), NOW)).toEqual({
      fiveHour: null,
      weekly: null,
    })
  })
})

describe('lastLineContaining', () => {
  it('finds the last match from the end, across chunk boundaries and CRLF', async () => {
    const path = join(dir, 'big.jsonl')
    const filler = 'x'.repeat(100_000)
    await writeFile(path, `{"primary":{"n":1}}\r\n${filler}\r\n{"primary":{"n":2}}\r\n${filler}\n`)
    const needle = Buffer.from('"primary":{')
    expect(await lastLineContaining(path, needle)).toBe('{"primary":{"n":2}}')
    await writeFile(path, `{"primary":{"n":3}}`)
    expect(await lastLineContaining(path, needle)).toBe('{"primary":{"n":3}}')
    await writeFile(path, filler)
    expect(await lastLineContaining(path, needle)).toBeNull()
  })
})
