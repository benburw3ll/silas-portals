import { fakeContext } from '@widgetbutler/sdk/testing'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { status, UsageStatus } from '../contract.ts'
import { usagePlugin } from '../server/index.ts'
import { apiBudget } from '../server/status.ts'

const NOW = new Date('2026-11-02T12:00:00Z')
const caps = { dailyUsd: 1, monthlyUsd: 5, totalUsd: 5, callerDailyUsd: 0.5 }
const spend = (today: number, month: number, total: number) => ({
  today,
  month,
  total,
  todayCalls: 3,
  todayBySource: {},
  caps,
})

describe('apiBudget', () => {
  it('shows what is left of the tightest cap, to one decimal', () => {
    expect(apiBudget(spend(0.12, 1.84, 4.2))).toMatchObject({ leftPct: 16, blockedBy: null })
    expect(apiBudget(spend(0.2, 0.5, 0.5)).leftPct).toBe(80)
    expect(apiBudget(spend(0.0123, 0.0123, 0.0123)).leftPct).toBe(98.8)
  })

  it('names the cap that blocks calls, as v0.1 does', () => {
    expect(apiBudget(spend(1, 1, 1))).toMatchObject({ leftPct: 0, blockedBy: 'daily' })
    expect(apiBudget(spend(0.2, 5, 5)).blockedBy).toBe('total')
    expect(apiBudget({ ...spend(0.2, 5, 4), caps: { ...caps, totalUsd: 10 } }).blockedBy).toBe(
      'monthly',
    )
    expect(apiBudget(spend(2, 2, 2)).leftPct).toBe(0)
  })
})

describe('the usage plugin', () => {
  let home: string
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'wb-usage-plugin-'))
    await mkdir(join(home, 'legacy', 'data'), { recursive: true })
    await mkdir(join(home, 'codex'))
    await writeFile(
      join(home, 'legacy', 'data', 'claude-limits.json'),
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
      legacyRoot: join(home, 'legacy'),
      usage: spend(0.25, 1, 2),
    })
    const out = UsageStatus.parse(await action?.run({}, ctx))
    expect(out).toMatchObject({
      at: NOW.toISOString(),
      codex: { fiveHour: null, weekly: null },
      claude: { fiveHour: { leftPct: 80 }, weekly: null, stale: false },
      api: { leftPct: 60, today: 0.25, todayCalls: 3, blockedBy: null },
    })
  })

  it('leaves the Claude limits empty without a v0.1 checkout, and sends updates from its job', async () => {
    const plugin = usagePlugin({ codexSessions: join(home, 'codex') })
    const { job, emitted } = fakeContext({ now: NOW, legacyRoot: null })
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
})
