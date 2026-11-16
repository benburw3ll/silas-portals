// GET /v1/nudges/stats (#146): a synthetic month of tracked runs gives the expected counts and
// medians, by weekday and hour, to an admin only; a portal's token, even one that may glance at
// the nudges, gets 403. Synthetic portals and days only.
import { defineManifest, definePlugin, SDK_API_VERSION } from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import { median } from '../src/nudges/stats.ts'
import { MONTH, MONTH_SLICES, MONTH_STATS, writeMonth } from './fixtures/nudge-month.ts'
import { examplePlugin, testApp } from './helpers.ts'

/** A portal that listens to the nudge events, so GET /v1/nudges gives it the glance. */
const scorer = definePlugin({
  manifest: defineManifest({
    id: 'zorbscore',
    name: 'Zorbscore',
    version: '0.1.0',
    description: 'A test portal that keeps a score.',
    apiVersion: SDK_API_VERSION,
    listens: ['core.nudgeStarted'],
  }),
})

describe('GET /v1/nudges/stats', () => {
  it('gives an admin the month’s counts and medians, by weekday and hour', async () => {
    const now = () => new Date(`${MONTH.to}T12:00:00.000Z`)
    const t = await testApp({ plugins: [examplePlugin, scorer], nudges: true, now })
    await writeMonth(t.db)
    const get = async (query = '') =>
      (await t.call('GET', `/v1/nudges/stats${query}`, { token: t.admin })).json()
    const body = (await get(`?from=${MONTH.from}&to=${MONTH.to}`)) as {
      nudges: { byWeekday: Record<string, unknown>; byHour: Record<string, unknown> }[]
    }
    expect(body).toMatchObject({ ...MONTH, nudges: MONTH_STATS })
    expect(body.nudges[0]?.byWeekday.Tue).toEqual(MONTH_SLICES.tuesday)
    expect(body.nudges[0]?.byHour['07']).toEqual(MONTH_SLICES.seven)
    // By default, the last 30 days to today: the same month.
    expect(await get()).toEqual(body)
    const one = (await get(`?from=${MONTH.from}&to=${MONTH.from}`)) as typeof body
    expect(one.nudges.map((n) => n.byWeekday)).toEqual([
      { Tue: { acted: 1, snoozed: 0, dismissed: 0, ignored: 0, dodged: 0 } },
      { Tue: { acted: 1, snoozed: 0, dismissed: 0, ignored: 0, dodged: 0 } },
    ])
  })

  it('refuses a portal’s token, even one that glances at the nudges, and a bad range', async () => {
    const t = await testApp({ plugins: [examplePlugin, scorer], nudges: true })
    await writeMonth(t.db)
    const glance = (await t.tokens.create('widget:zorbscore', ['plugin:zorbscore'])).token
    expect((await t.call('GET', '/v1/nudges', { token: glance })).status).toBe(200)
    const refused = await t.call('GET', '/v1/nudges/stats', { token: glance })
    expect(refused.status).toBe(403)
    expect(JSON.stringify(await refused.json())).not.toMatch(/zorbtrack|acted/)
    for (const query of [
      '?from=2030-02-01&to=2030-01-01',
      '?from=2029-01-01&to=2030-03-01',
      '?to=x',
    ]) {
      const res = await t.call('GET', `/v1/nudges/stats${query}`, { token: t.admin })
      expect(res.status).toBe(400)
    }
  })

  it('takes the middle value, or the mean of the two middle ones', () => {
    expect([median([]), median([5]), median([9, 1, 5]), median([4, 1, 2, 3])]).toEqual([
      null,
      5,
      5,
      3,
    ])
  })
})
