import { fakeContext } from '@silas/sdk/testing'
import { describe, expect, it } from 'vitest'
import { usagePlugin } from '../server/index.ts'

const caps = { dailyUsd: 1, monthlyUsd: 15, totalUsd: null, callerDailyUsd: 0.5, warnPct: 80 }

describe('/usage', () => {
  it('shows API spend against the caps, and today’s callers by spend, without AI', async () => {
    const command = usagePlugin({ codexSessions: 'unused' }).commands.find(
      (c) => c.command === 'usage',
    )
    const { ctx } = fakeContext({
      usage: {
        today: 0.0123,
        month: 1.84,
        total: 4.2,
        todayCalls: 3,
        todayBySource: { 'core:hue': 0.002, 'core:assistant': 0.0103 },
        caps,
      },
    })
    expect(await command?.run('', ctx)).toEqual({
      text: [
        '**Claude API**',
        '- today $0.0123 of $1, 3 calls',
        '- this month $1.84 of $15',
        '- in total $4.20',
        'Today by caller: core:assistant $0.0103, core:hue $0.0020',
      ].join('\n'),
    })
    const { ctx: quiet } = fakeContext({ usage: { caps } })
    expect((await command?.run('', quiet))?.text).not.toContain('Today by caller')

    // Past 80% of the monthly cap, with a total cap set.
    const { ctx: near } = fakeContext({
      usage: { today: 0.1, month: 12, total: 30, caps: { ...caps, totalUsd: 40 } },
    })
    const text = (await command?.run('', near))?.text ?? ''
    expect(text).toContain('- in total $30.00 of $40')
    expect(text).toContain('⚠️ Past 80% of the monthly cap.')
  })
})
