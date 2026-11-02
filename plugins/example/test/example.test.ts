import { ActionError, type ActionImpl, type PluginContext } from '@widgetbutler/sdk'
import { describe, expect, it } from 'vitest'
import { echo } from '../contract.ts'
import plugin from '../server/index.ts'

const NOW = new Date('2026-01-02T03:04:05.000Z')
const noop = () => undefined

function fakeContext() {
  const emitted: { topic: string; payload: unknown }[] = []
  const ctx: PluginContext = {
    log: { debug: noop, info: noop, warn: noop, error: noop },
    signal: new AbortController().signal,
    now: () => NOW,
    emit: (event, payload) => {
      emitted.push({ topic: event.topic, payload })
    },
  }
  return { ctx, emitted }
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

describe('example.heartbeat', () => {
  it('emits a heartbeat', async () => {
    const { ctx, emitted } = fakeContext()
    const [job] = plugin.jobs
    await job?.run({ ...ctx, scheduledFor: NOW })
    expect(emitted).toEqual([{ topic: 'example.heartbeat', payload: { at: NOW.toISOString() } }])
  })
})
