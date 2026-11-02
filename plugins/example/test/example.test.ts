import { ActionError, type ActionImpl, type AiRequest, type PluginContext } from '@widgetbutler/sdk'
import { describe, expect, it } from 'vitest'
import { echo } from '../contract.ts'
import plugin from '../server/index.ts'

const NOW = new Date('2026-01-02T03:04:05.000Z')
const noop = () => undefined

function fakeContext() {
  const emitted: { topic: string; payload: unknown }[] = []
  const asked: AiRequest[] = []
  const ctx: PluginContext = {
    log: { debug: noop, info: noop, warn: noop, error: noop },
    signal: new AbortController().signal,
    now: () => NOW,
    owner: () => ({
      name: 'Sam',
      timeZone: 'UTC',
      units: { weight: 'kg', length: 'cm', temperature: 'c' },
    }),
    dayOf: (at = NOW) => at.toISOString().slice(0, 10),
    emit: (event, payload) => {
      emitted.push({ topic: event.topic, payload })
    },
    ai: {
      ask: (request) => {
        asked.push(request)
        return Promise.resolve({
          text: 'Paris.',
          stopReason: 'end_turn',
          model: request.model ?? 'claude-opus-5-5',
          usd: 0.0002,
          usage: { inputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 10 },
        })
      },
      askJson: () => Promise.reject(new Error('not used')),
    },
  }
  return { ctx, emitted, asked }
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
