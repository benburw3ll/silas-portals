import { ActionError, type ActionImpl } from '@widgetbutler/sdk'
import { fakeContext as fake } from '@widgetbutler/sdk/testing'
import { testDb } from '@widgetbutler/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { echo } from '../contract.ts'
import plugin from '../server/index.ts'

const NOW = new Date('2026-01-02T03:04:05.000Z')

const fakeContext = () => {
  const f = fake({ now: NOW, reply: () => ({ text: 'Paris.', usd: 0.0002 }) })
  return { ...f, ctx: f.job }
}

function action(name: string): ActionImpl {
  const found = plugin.actions.find((a) => a.contract.name === name)
  if (found === undefined) throw new Error(`no action ${name}`)
  return found
}

describe('example.echo', () => {
  it('repeats the text and announces it', async () => {
    const { ctx, emitted } = fakeContext()
    expect(await action('example.echo').run({ text: 'hi', times: 3 }, ctx)).toEqual({
      text: 'hi hi hi',
    })
    expect(emitted).toEqual([
      { topic: 'example.echoed', payload: { length: 8, at: NOW.toISOString() } },
    ])
  })

  it('defaults to once and limits the text', () => {
    expect(echo.input.parse({ text: 'hi' })).toEqual({ text: 'hi', times: 1 })
    expect(echo.input.safeParse({ text: 'x'.repeat(201) }).success).toBe(false)
  })

  it('refuses blank text with an expected error', async () => {
    const { ctx } = fakeContext()
    await expect(action('example.echo').run({ text: '   ', times: 1 }, ctx)).rejects.toThrow(
      ActionError,
    )
  })
})

describe('example.convert', () => {
  it('converts between kilograms and pounds', async () => {
    const { ctx } = fakeContext()
    const convert = (value: number, from: string, to: string) =>
      action('example.convert').run({ value, from, to }, ctx)
    expect(await convert(1, 'lb', 'kg')).toEqual({ value: 0.45359237, unit: 'kg' })
    expect(await convert(0.45359237, 'kg', 'lb')).toEqual({ value: 1, unit: 'lb' })
    expect(await convert(70, 'kg', 'kg')).toEqual({ value: 70, unit: 'kg' })
  })
})

describe('example.ask', () => {
  it('asks Haiku for a short answer and reports the cost', async () => {
    const { ctx, asked } = fakeContext()
    expect(await action('example.ask').run({ question: 'Capital of France?' }, ctx)).toEqual({
      answer: 'Paris.',
      usd: 0.0002,
    })
    expect(asked).toEqual([
      expect.objectContaining({
        model: 'claude-haiku-5-5',
        maxTokens: 1024,
        messages: [{ role: 'user', content: 'Capital of France?' }],
      }),
    ])
  })
})

describe('example.heartbeat', () => {
  it('emits a heartbeat', async () => {
    const { ctx, emitted } = fakeContext()
    const [job] = plugin.jobs
    await job?.run({ ...ctx, scheduledFor: NOW })
    expect(emitted).toEqual([{ topic: 'example.heartbeat', payload: { at: NOW.toISOString() } }])
  })
})

describe('example notes (plugin storage)', () => {
  it('saves notes in its own table and lists them newest first', async () => {
    const db = testDb(plugin.migrations)
    const { ctx } = fake({ now: NOW, db })
    expect(await action('example.addNote').run({ text: 'first' }, ctx)).toEqual({ id: 1 })
    expect(await action('example.addNote').run({ text: 'second' }, ctx)).toEqual({ id: 2 })
    expect(await action('example.notes').run({ limit: 10 }, ctx)).toEqual({
      notes: [
        { id: 2, text: 'second', createdAt: NOW.toISOString() },
        { id: 1, text: 'first', createdAt: NOW.toISOString() },
      ],
    })
  })

  it('needs a database, and says so', async () => {
    const { ctx } = fake({ now: NOW })
    await expect(action('example.notes').run({ limit: 1 }, ctx)).rejects.toThrow(/no database/)
  })
})
