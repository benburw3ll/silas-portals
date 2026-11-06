import { fakeContext } from '@silas/sdk/testing'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { status, UsageStatus } from '../contract.ts'
import { usagePlugin } from '../server/index.ts'
import { apiBudget } from '../server/status.ts'

const NOW = new Date('2026-11-02T12:00:00Z')
const caps = { dailyUsd: 1, monthlyUsd: 15, totalUsd: null, callerDailyUsd: 0.5, warnPct: 80 }
const spend = (today: number, month: number, total: number) => ({
  today,
  month,
  total,
  todayCalls: 3,
  todayBySource: {},
  caps,
})

describe('apiBudget', () => {
  it('shows what is left of the tightest cap, to one decimal; no total cap only counts', () => {
    expect(apiBudget(spend(0.12, 13.2, 40))).toMatchObject({ leftPct: 12, blockedBy: null })
    expect(apiBudget(spend(0.2, 0.5, 0.5)).leftPct).toBe(80)
    expect(apiBudget(spend(0.0123, 0.0123, 0.0123)).leftPct).toBe(98.8)
  })

  it('names the cap that blocks calls', () => {
    expect(apiBudget(spend(1, 1, 1))).toMatchObject({ leftPct: 0, blockedBy: 'daily' })
    expect(apiBudget(spend(0.2, 15, 15)).blockedBy).toBe('monthly')
    expect(apiBudget({ ...spend(0.2, 5, 10), caps: { ...caps, totalUsd: 10 } }).blockedBy).toBe(
      'total',
    )
    expect(apiBudget(spend(2, 2, 2)).leftPct).toBe(0)
  })

  it('warns past the warning share of the daily or the monthly cap', () => {
    expect(apiBudget(spend(0.8, 1, 1)).near).toBe('daily')
    expect(apiBudget(spend(0.1, 12, 12)).near).toBe('monthly')
    expect(apiBudget(spend(0.79, 11.9, 100)).near).toBeNull()
  })
})

describe('the usage plugin', () => {
  let home: string
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'wb-usage-plugin-'))
    await mkdir(join(home, 'data'))
    await mkdir(join(home, 'codex'))
    await writeFile(
      join(home, 'data', 'claude-limits.json'),
      JSON.stringify({
        five_hour: { used_percentage: 20, resets_at: Date.parse('2026-11-02T14:00:00Z') / 1000 },
      }),
    )
  })
  afterEach(async () => {
    await rm(home, { recursive: true, force: true })
  })

  it('answers usage.status within its contract, from all three sources', async () => {
    const plugin = usagePlugin({ codexSessions: join(home, 'codex') })
    const action = plugin.actions.find((a) => a.contract === status)
    const { ctx } = fakeContext({
      now: NOW,
      dataHome: join(home, 'data'),
      usage: spend(0.25, 1, 2),
    })
    const out = UsageStatus.parse(await action?.run({}, ctx))
    expect(out).toMatchObject({
      at: NOW.toISOString(),
      codex: { fiveHour: null, weekly: null },
      claude: { fiveHour: { leftPct: 80 }, weekly: null, stale: false },
      api: { leftPct: 75, today: 0.25, todayCalls: 3, blockedBy: null },
    })
  })

  it('leaves the Claude limits empty without a data home, and sends updates from its job', async () => {
    const plugin = usagePlugin({ codexSessions: join(home, 'codex') })
    const { job, emitted } = fakeContext({ now: NOW, dataHome: null })
    await plugin.jobs[0]?.run(job)
    expect(plugin.jobs[0]).toMatchObject({
      name: 'usage.refresh',
      schedule: '* * * * *',
      catchUp: false,
    })
    expect(emitted).toEqual([
      {
        topic: 'usage.updated',
        payload: expect.objectContaining({
          claude: { fiveHour: null, weekly: null, updatedAt: null, stale: false },
        }) as unknown,
      },
    ])
  })

  it('sends usage.windowReset once, after a window it saw ahead has reset', async () => {
    const plugin = usagePlugin({ codexSessions: join(home, 'codex') })
    const run = async (now: Date) => {
      const { job, emitted } = fakeContext({ now, dataHome: join(home, 'data') })
      await plugin.jobs[0]?.run(job)
      return emitted.filter((e) => e.topic === 'usage.windowReset')
    }
    expect(await run(NOW)).toEqual([])
    const after = new Date('2026-11-02T14:01:00Z')
    expect(await run(after)).toEqual([
      {
        topic: 'usage.windowReset',
        payload: { tool: 'claude', window: 'fiveHour', at: '2026-11-02T14:00:00.000Z' },
      },
    ])
    expect(await run(after)).toEqual([])
  })
})
