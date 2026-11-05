// A PluginContext for plugin server tests: a fixed clock, a UTC owner, no logging, and records
// of what the code emitted and asked Claude.
import { ActionError } from '../action.ts'
import type { AiReply, AiRequest, AiUsageStatus, PluginAi } from '../ai.ts'
import type { AlertMessage, AlertStatus, PluginAlerts } from '../alert.ts'
import type { JobContext, PluginContext, PluginDb, PluginLogger } from '../context.ts'
import { exportPathSegments, type PluginExports } from '../exports.ts'
import type { PluginMode } from '../mode.ts'
import type { OwnerInfo } from '../profile.ts'

export interface FakeContextOptions {
  now?: Date
  owner?: Partial<OwnerInfo>
  legacyRoot?: string | null
  /** v0.1's Documents folder for shadow imports; null by default. */
  legacyDocuments?: string | null
  /** What ctx.ai.ask answers; a short fixed reply by default. */
  reply?: (request: AiRequest) => Partial<AiReply>
  /** What ctx.ai.askJson answers, before the schema checks it; askJson rejects when unset. */
  json?: (request: AiRequest) => unknown
  /** What ctx.ai.usage() reports; nothing spent by default. */
  usage?: Partial<AiUsageStatus>
  signal?: AbortSignal
  /** Where ctx.log goes; nowhere by default. A test can collect lines to check what's logged. */
  log?: PluginLogger
  /** The plugin's database (testDb() from "@widgetbutler/sdk/testing/db"). None by default. */
  db?: PluginDb
  /** "write" by default. In "shadow", ctx.ai and ctx.exports.write refuse, as core's do. */
  mode?: PluginMode
  /**
   * The plugin's export folder, as a map from "/"-separated path to bytes: ctx.exports reads
   * from it and writes into it. A new, empty one by default (FakeContext.files).
   */
  files?: Map<string, Uint8Array>
  /** Alerts the owner switched off, by name: raise answers "off" for them. */
  alertsOff?: readonly string[]
  /** Alert options the owner changed, by alert name; the alert's defaults fill in the rest. */
  alertOptions?: Record<string, Record<string, unknown>>
  /** The plugin's secrets by short name ("bridge" for "<id>.bridge"); none by default. */
  secrets?: Record<string, string>
}

export interface FakeRaise {
  alert: string
  key: string
  message: AlertMessage
  status: AlertStatus
}

export interface FakeContext {
  ctx: PluginContext
  /** For jobs: ctx plus the scheduled time (now). */
  job: JobContext
  emitted: { topic: string; payload: unknown }[]
  asked: AiRequest[]
  /** The fake export folder: what ctx.exports.read finds and ctx.exports.write left. */
  files: Map<string, Uint8Array>
  /** Every ctx.alerts.raise, with what it answered. */
  raised: FakeRaise[]
  /** Every ctx.alerts.resolve that ended an alert. */
  resolved: { alert: string; key: string; text: string | null }[]
}

const noop = () => undefined

/** Stands in for ctx.db when a test gave none, so a plugin that needs one fails clearly. */
const noDb = new Proxy({} as PluginDb, {
  get: () => {
    throw new Error('fakeContext: no database; pass { db: testDb(migrations) }')
  },
})

const readOnly = () =>
  Promise.reject(new ActionError('read_only', 'Shadow mode: AI calls are off.', 409))

/** ctx.exports over a map, with one folder, the same checks and the same shadow refusal. */
function fakeExports(files: Map<string, Uint8Array>, mode: PluginMode): PluginExports {
  const key = (path: string) => exportPathSegments(path).join('/')
  return {
    write: (path, data) => {
      const k = key(path)
      if (mode === 'shadow') {
        return Promise.reject(new ActionError('read_only', 'Shadow mode: no exports.', 409))
      }
      const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
      const old = files.get(k)
      if (old?.length === bytes.length && old.every((b, i) => b === bytes[i])) {
        return Promise.resolve([{ folder: 0, status: 'unchanged' }])
      }
      files.set(k, bytes)
      return Promise.resolve([{ folder: 0, status: 'written' }])
    },
    read: (path) => Promise.resolve(files.get(key(path)) ?? null),
  }
}

/**
 * ctx.alerts as core keeps them, minus Telegram: one open alert per name and key until it's
 * resolved, "off" for switched-off alerts and "shadow" in shadow mode. Holds (snooze, mute) come
 * from button presses, which tests call through alert.onButton directly.
 */
function fakeAlerts(
  mode: PluginMode,
  opts: FakeContextOptions,
  raised: FakeRaise[],
  resolved: FakeContext['resolved'],
): PluginAlerts {
  const open = new Set<string>()
  const id = (alert: string, key: string) => JSON.stringify([alert, key])
  return {
    raise: (alert, key, message) => {
      const status: AlertStatus =
        mode === 'shadow'
          ? 'shadow'
          : (opts.alertsOff ?? []).includes(alert.name)
            ? 'off'
            : open.has(id(alert.name, key))
              ? 'open'
              : 'sent'
      if (status === 'sent') open.add(id(alert.name, key))
      raised.push({ alert: alert.name, key, message, status })
      return Promise.resolve(status)
    },
    resolve: (alert, key, message) => {
      if (mode === 'shadow' || !open.delete(id(alert.name, key))) return Promise.resolve(false)
      resolved.push({ alert: alert.name, key, text: message?.text ?? null })
      return Promise.resolve(true)
    },
    options: (alert) => Promise.resolve(alert.options.parse(opts.alertOptions?.[alert.name] ?? {})),
  }
}

export function fakeContext(opts: FakeContextOptions = {}): FakeContext {
  const now = opts.now ?? new Date('2026-01-02T03:04:05.000Z')
  const mode = opts.mode ?? 'write'
  const files = opts.files ?? new Map<string, Uint8Array>()
  const owner: OwnerInfo = {
    name: 'Sam',
    timeZone: 'UTC',
    units: { weight: 'kg', length: 'cm', temperature: 'c' },
    ...opts.owner,
  }
  const emitted: FakeContext['emitted'] = []
  const asked: AiRequest[] = []
  const raised: FakeRaise[] = []
  const resolved: FakeContext['resolved'] = []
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
    askJson: (schema, request) => {
      if (opts.json === undefined) {
        return Promise.reject(new Error('fakeContext: askJson is not set up (pass json)'))
      }
      asked.push(request)
      const answer = opts.json(request)
      return Promise.resolve({
        text: JSON.stringify(answer),
        stopReason: 'end_turn',
        model: request.model ?? 'claude-opus-5-5',
        usd: 0,
        usage: { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 },
        output: schema.parse(answer),
      })
    },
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
    log: opts.log ?? { debug: noop, info: noop, warn: noop, error: noop },
    signal: opts.signal ?? new AbortController().signal,
    now: () => now,
    owner: () => owner,
    dayOf: (at = now) => new Intl.DateTimeFormat('en-CA', { timeZone: owner.timeZone }).format(at),
    emit: (event, payload) => {
      emitted.push({ topic: event.topic, payload: event.payload.parse(payload) })
    },
    ai: mode === 'shadow' ? { ...ai, ask: readOnly, askJson: readOnly } : ai,
    db: opts.db ?? noDb,
    exports: fakeExports(files, mode),
    alerts: fakeAlerts(mode, opts, raised, resolved),
    secrets: { get: (name) => Promise.resolve(opts.secrets?.[name] ?? null) },
    mode: () => mode,
    legacyRoot: opts.legacyRoot ?? null,
    legacyDocuments: opts.legacyDocuments ?? null,
  }
  return { ctx, job: { ...ctx, scheduledFor: now }, emitted, asked, files, raised, resolved }
}
