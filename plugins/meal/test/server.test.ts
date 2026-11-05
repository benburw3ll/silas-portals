import { fakeContext } from '@widgetbutler/sdk/testing'
import { describe, expect, it } from 'vitest'
import { status, Summary } from '../contract.ts'
import plugin from '../server/index.ts'

const NOW = new Date('2026-01-02T03:04:05.000Z')

describe('meal on the server', () => {
  it('answers meal.status within its contract', async () => {
    const { ctx } = fakeContext({ now: NOW })
    const action = plugin.actions.find((a) => a.contract === status)
    expect(Summary.parse(await action?.run({}, ctx))).toMatchObject({ at: NOW.toISOString() })
  })

  it('sends meal.updated from its job', async () => {
    const { job, emitted } = fakeContext({ now: NOW })
    await plugin.jobs[0]?.run(job)
    expect(emitted.map((e) => e.topic)).toEqual(['meal.updated'])
  })
})
