import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { add, status, Summary } from '../contract.ts'
import plugin from '../server/index.ts'

const NOW = new Date('2026-01-02T03:04:05.000Z')
const action = (contract: unknown) => {
  const found = plugin.actions.find((a) => a.contract === contract)
  if (found === undefined) throw new Error('no such action')
  return found
}

describe('todo on the server', () => {
  it('reports its state (#206)', async () => {
    const { ctx } = fakeContext({ now: NOW })
    expect(await plugin.status?.(ctx)).toEqual({ state: 'ready' })
  })

  it('gives its portal master a daily line', async () => {
    const { ctx } = fakeContext({ now: NOW, db: testDb(plugin.migrations) })
    expect(await plugin.knows?.dailyLine(ctx.dayOf(), ctx)).toBeNull()
    await action(add).run({}, ctx)
    expect(await plugin.knows?.dailyLine(ctx.dayOf(), ctx)).toBe('Counted 1.')
  })

  it('counts today in its table, and answers todo.status with it', async () => {
    const { ctx, emitted } = fakeContext({ now: NOW, db: testDb(plugin.migrations) })
    expect(Summary.parse(await action(status).run({}, ctx)).message).toBe('Today: 0')
    await action(add).run({}, ctx)
    expect(Summary.parse(await action(add).run({}, ctx)).message).toBe('Today: 2')
    expect(emitted.filter((e) => e.topic === 'todo.updated')).toHaveLength(2)
    expect(emitted.filter((e) => e.topic === 'todo.added').map((e) => e.payload)).toEqual([
      { day: '2026-01-02', count: 1, at: NOW.toISOString() },
      { day: '2026-01-02', count: 2, at: NOW.toISOString() },
    ])
  })

  it('sends todo.updated from its job', async () => {
    const { job, emitted } = fakeContext({ now: NOW, db: testDb(plugin.migrations) })
    await plugin.jobs[0]?.run(job)
    expect(emitted.map((e) => e.topic)).toEqual(['todo.updated'])
  })

  it('sends the evening reminder once a day, and keeps quiet after Done', async () => {
    const { job, raised } = fakeContext({ now: NOW })
    const remind = plugin.jobs.find((j) => j.name === 'todo.remind')
    await remind?.run(job)
    await remind?.run(job)
    expect(raised.map((r) => r.status)).toEqual(['sent', 'open'])
    const answer = await plugin.alerts[0]?.onButton(
      { key: raised[0]?.key ?? '', button: 'done' },
      job,
    )
    expect(answer).toMatchObject({ mute: true })
  })

  it('answers /todo with the status and a Refresh button', async () => {
    const { ctx } = fakeContext({ now: NOW, db: testDb(plugin.migrations) })
    const reply = await plugin.commands[0]?.run('', ctx)
    expect(reply?.text).toContain('**To-do:**')
    expect(reply?.buttons).toEqual([[{ text: 'Refresh', command: '/todo' }]])
  })
})
