import { describe, expect, it } from 'vitest'
import type { ToolRun, TurnResult } from '../src/assistant/loop.ts'
import {
  routeTurn,
  shouldRetry,
  startsSticky,
  STICKY_MS,
  type RouteInput,
  type RouteReason,
} from '../src/assistant/route.ts'
import { defaultSettings } from '../src/assistant/settings.ts'

const NOW = new Date('2026-03-10T12:00:00Z')
const settings = defaultSettings('2026-03-10')
const HAIKU = 'claude-haiku-5-5'
const SONNET = 'claude-sonnet-5-5'
const ago = (ms: number) => new Date(NOW.getTime() - ms)

describe('routeTurn', () => {
  const cases: [string, Partial<RouteInput>, string, RouteReason][] = [
    ['a plain message', { text: 'lights off in the den' }, HAIKU, 'plain'],
    ['/think', { text: 'lights off', explicit: SONNET }, SONNET, 'explicit'],
    ['a picked model', { text: 'hi', explicit: 'claude-opus-5-5' }, 'claude-opus-5-5', 'explicit'],
    ['an analysis word', { text: 'Why is the lamp blinking?' }, SONNET, 'analysis'],
    ['a phrase in any case', { text: 'SHOULD I water the fern' }, SONNET, 'analysis'],
    ['a plural', { text: 'any trends this week' }, SONNET, 'analysis'],
    ['only part of a word', { text: 'should it rain, whyte' }, HAIKU, 'plain'],
    ['a long message', { text: 'a'.repeat(601) }, SONNET, 'long'],
    ['just long enough', { text: 'a'.repeat(600) }, HAIKU, 'plain'],
    ['three portals', { text: 'hi', portals: 3 }, SONNET, 'portals'],
    ['two portals', { text: 'hi', portals: 2 }, HAIKU, 'plain'],
    ['portals not known', { text: 'hi', portals: null }, HAIKU, 'plain'],
    ['sticky', { text: 'and then?', last: { model: SONNET, at: ago(60_000) } }, SONNET, 'sticky'],
    [
      'sticky ran out',
      { text: 'and then?', last: { model: SONNET, at: ago(STICKY_MS) } },
      HAIKU,
      'plain',
    ],
    ['last was plain', { text: 'ok', last: { model: HAIKU, at: ago(1000) } }, HAIKU, 'plain'],
    ['low budget', { text: 'why so dim', portals: 5, lowBudget: true }, HAIKU, 'plain'],
    ['low budget, /think', { text: 'why', lowBudget: true, explicit: SONNET }, SONNET, 'explicit'],
    [
      'escalation off',
      { text: 'why', settings: { ...settings, escalation: { ...settings.escalation, on: false } } },
      HAIKU,
      'plain',
    ],
    [
      'stickiness off',
      {
        text: 'next',
        last: { model: SONNET, at: ago(1000) },
        settings: { ...settings, escalation: { ...settings.escalation, sticky: false } },
      },
      HAIKU,
      'plain',
    ],
  ]
  it.each(cases)('%s', (_, input, model, reason) => {
    expect(routeTurn({ text: '', settings, now: NOW, ...input })).toEqual({ model, reason })
  })
})

describe('startsSticky', () => {
  const cases: [string, RouteReason, boolean, boolean][] = [
    ['a plain turn', 'plain', false, false],
    ['analysis words', 'analysis', false, true],
    ['a long message', 'long', false, true],
    ['many portals', 'portals', false, true],
    ['a retry', 'retry', false, true],
    ['/think', 'explicit', false, true],
    ['a model picked in Try it', 'explicit', true, false],
    ['a sticky turn does not renew itself', 'sticky', false, false],
  ]
  it.each(cases)('%s', (_, reason, picked, keeps) => {
    expect(startsSticky({ model: SONNET, reason }, picked)).toBe(keeps)
  })
})

describe('shouldRetry', () => {
  const run = (writes: boolean, outcome: ToolRun['outcome']): ToolRun => ({
    tool: 't',
    label: 'T',
    writes,
    outcome,
  })
  const result = (r: Partial<TurnResult>): TurnResult => ({
    text: 'x',
    tools: [],
    rounds: 1,
    usd: 0,
    stop: 'answered',
    ran: [],
    ...r,
  })
  const plain = { model: HAIKU, reason: 'plain' } as const
  const cases: [string, Partial<TurnResult>, boolean][] = [
    ['an answer', {}, false],
    ['a refusal', { stop: 'refused' }, true],
    ['cut short', { stop: 'cut-short' }, true],
    ['every tool round used', { rounds: 7 }, true],
    ['cut short after reads', { stop: 'cut-short', ran: [run(false, 'done')] }, true],
    ['cut short after a failed write', { stop: 'cut-short', ran: [run(true, 'failed')] }, true],
    ['cut short after a write', { stop: 'cut-short', ran: [run(true, 'done')] }, false],
    ['cut short, a write unsure', { stop: 'cut-short', ran: [run(true, 'unsure')] }, false],
    ['a cap', { stop: 'cap' }, false],
  ]
  it.each(cases)('%s', (_, r, retry) => {
    expect(shouldRetry(plain, result(r), settings)).toBe(retry)
  })

  it('never retries an escalated turn, or in low-budget mode', () => {
    const cut = result({ stop: 'cut-short' })
    expect(shouldRetry({ model: SONNET, reason: 'analysis' }, cut, settings)).toBe(false)
    expect(shouldRetry(plain, cut, settings, true)).toBe(false)
  })
})
