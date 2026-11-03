// A PluginContext for plugin server tests: a fixed clock, a UTC owner, no logging, and records
// of what the code emitted and asked Claude.
import type { AiReply, AiRequest, AiUsageStatus, PluginAi } from '../ai.ts'
import type { JobContext, PluginContext } from '../context.ts'
import type { OwnerInfo } from '../profile.ts'

export interface FakeContextOptions {
  now?: Date
  owner?: Partial<OwnerInfo>
  legacyRoot?: string | null
  /** What ctx.ai.ask answers; a short fixed reply by default. */
  reply?: (request: AiRequest) => Partial<AiReply>
  /** What ctx.ai.usage() reports; nothing spent by default. */
  usage?: Partial<AiUsageStatus>
  signal?: AbortSignal
}

export interface FakeContext {
  ctx: PluginContext
  /** For jobs: ctx plus the scheduled time (now). */
  job: JobContext
  emitted: { topic: string; payload: unknown }[]
  asked: AiRequest[]
}

const noop = () => undefined

export function fakeContext(opts: FakeContextOptions = {}): FakeContext {
  const now = opts.now ?? new Date('2026-01-02T03:04:05.000Z')
  const owner: OwnerInfo = {
    name: 'Sam',
    timeZone: 'UTC',
    units: { weight: 'kg', length: 'cm', temperature: 'c' },
    ...opts.owner,
  }
  const emitted: FakeContext['emitted'] = []
  const asked: AiRequest[] = []
  const ai: PluginAi = {
    ask: (request) => {
      asked.push(request)
      return Promise.resolve({
        text: 'ok',
        stopReason: 'end_turn',
        model: request.model ?? 'claude-opus-5-5',
        usd: 0,
        usage: { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 },
        ...opts.reply?.(request),
      })
    },
    askJson: () => Promise.reject(new Error('fakeContext: askJson is not set up')),
    usage: () =>
      Promise.resolve({
        today: 0,
        month: 0,
        total: 0,
        todayCalls: 0,
        todayBySource: {},
        caps: { dailyUsd: 1, monthlyUsd: 5, totalUsd: 5, callerDailyUsd: 0.5 },
        ...opts.usage,
      }),
  }
  const ctx: PluginContext = {
    log: { debug: noop, info: noop, warn: noop, error: noop },
    signal: opts.signal ?? new AbortController().signal,
    now: () => now,
    owner: () => owner,
    dayOf: (at = now) => new Intl.DateTimeFormat('en-CA', { timeZone: owner.timeZone }).format(at),
    emit: (event, payload) => {
      emitted.push({ topic: event.topic, payload: event.payload.parse(payload) })
    },
    ai,
    legacyRoot: opts.legacyRoot ?? null,
  }
  return { ctx, job: { ...ctx, scheduledFor: now }, emitted, asked }
}
