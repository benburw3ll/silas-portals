// A PluginContext for plugin server tests: a fixed clock, a UTC owner, no logging, and records
// of what the code emitted and asked Claude.
import { ActionError } from '../action.ts'
import type { AiReply, AiRequest, AiUsageStatus, PluginAi } from '../ai.ts'
import type { AlertMessage, AlertStatus, PluginAlerts } from '../alert.ts'
import {
  BLOB_TYPES,
  blobTypesMessage,
  MAX_BLOB_BYTES,
  sniffBlobType,
  type PluginBlobs,
} from '../blobs.ts'
import type { JobContext, PluginContext, PluginDb, PluginLogger } from '../context.ts'
import { exportPathSegments, type PluginExports } from '../exports.ts'
import type { PluginLoopback } from '../loopback.ts'
import type { PluginMode } from '../mode.ts'
import type { OwnerInfo } from '../profile.ts'
import { SECRET_NAME, type PluginSecrets } from '../secrets.ts'

export interface FakeContextOptions {
  now?: Date
  owner?: Partial<OwnerInfo>
  /** ctx.dataHome; null by default. */
  dataHome?: string | null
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
  /**
   * "write" by default. In "shadow", ctx.ai, ctx.exports.write, changing a secret and
   * ctx.loopback refuse, as core's do.
   */
  mode?: PluginMode
  /**
   * The plugin's export folder, as a map from "/"-separated path to bytes: ctx.exports reads
   * from it and writes into it. A new, empty one by default (FakeContext.files).
   */
  files?: Map<string, Uint8Array>
  /**
   * The plugin's secrets, by their short name ("tokens"): ctx.secrets reads and writes this map.
   * A new, empty one by default (FakeContext.secrets). Changing one is refused in shadow.
   */
  secrets?: Map<string, string>
  /** The plugin's blobs, by id: ctx.blobs reads and writes this map. Empty by default. */
  blobs?: Map<string, Uint8Array>
  /**
   * Plays the provider for ctx.loopback: gets the sign-in URL (with the state "fake-state")
   * and returns the callback's query; `state` is filled in when left out. Return null for a
   * sign-in nobody finishes (a 409 "timeout"). ctx.loopback.receive rejects when unset.
   */
  loopback?: (url: string) => Record<string, string> | null
  /** Alerts the owner switched off, by name: raise answers "off" for them. */
  alertsOff?: readonly string[]
  /** Alert options the owner changed, by alert name; the alert's defaults fill in the rest. */
  alertOptions?: Record<string, Record<string, unknown>>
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
  /** The plugin's secrets by short name, as ctx.secrets left them. */
  secrets: Map<string, string>
  /** The plugin's blobs by id, as ctx.blobs left them. */
  blobs: Map<string, Uint8Array>
  /** The sign-in URLs ctx.loopback opened. */
  opened: string[]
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

const shadowRefusal = (what: string) =>
  new ActionError('read_only', `Shadow mode: ${what} are read-only.`, 409)

/** ctx.secrets over a map, with core's name check and shadow refusal. */
function fakeSecrets(secrets: Map<string, string>, mode: PluginMode): PluginSecrets {
  const named = (name: string) => {
    if (!SECRET_NAME.test(name)) throw new Error(`"${name}" is not a valid secret name.`)
    return name
  }
  const writable = (name: string) => {
    named(name)
    if (mode === 'shadow') throw shadowRefusal('secrets')
    return name
  }
  // A bad name or a shadow refusal rejects, as core's async methods do, rather than throwing.
  const later = <T>(run: () => T) =>
    new Promise<T>((resolve) => {
      resolve(run())
    })
  return {
    get: (name) => later(() => secrets.get(named(name)) ?? null),
    has: (name) => later(() => secrets.has(named(name))),
    set: (name, value) =>
      later(() => {
        secrets.set(writable(name), value)
      }),
    delete: (name) => later(() => secrets.delete(writable(name))),
    rotate: async (name, refresh) => {
      const next = await refresh(secrets.get(writable(name)) ?? null)
      secrets.set(name, next)
      return next
    },
  }
}

const hex = (bytes: ArrayBuffer) =>
  [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('')

/** ctx.blobs over a map, with core's checks: images and MP4s only, named by their SHA-256. */
function fakeBlobs(blobs: Map<string, Uint8Array>): PluginBlobs {
  return {
    put: async (data, opts) => {
      const types = opts?.types ?? BLOB_TYPES
      const type = sniffBlobType(data)
      if (
        data.length === 0 ||
        data.length > MAX_BLOB_BYTES ||
        type === null ||
        !types.includes(type)
      ) {
        throw new ActionError('invalid_blob', blobTypesMessage(types), 400)
      }
      const id = hex(await crypto.subtle.digest('SHA-256', new Uint8Array(data)))
      blobs.set(id, data)
      return { id, type, bytes: data.length }
    },
    get: (id) => {
      const data = blobs.get(id)
      const type = data === undefined ? null : sniffBlobType(data)
      if (data === undefined || type === null) return Promise.resolve(null)
      return Promise.resolve({ id, type, bytes: data.length, data })
    },
    delete: (id) => Promise.resolve(blobs.delete(id)),
  }
}

/** ctx.loopback with the test playing the provider. */
function fakeLoopback(
  provider: FakeContextOptions['loopback'],
  opened: string[],
  mode: PluginMode,
): PluginLoopback {
  return {
    receive: async (request) => {
      if (mode === 'shadow') throw shadowRefusal('sign-ins')
      if (provider === undefined) {
        throw new Error('fakeContext: loopback is not set up (pass loopback)')
      }
      const url = request.url('fake-state')
      opened.push(url)
      const answer = provider(url)
      const query = new URLSearchParams(answer ?? {})
      if (!query.has('state')) query.set('state', 'fake-state')
      if (answer === null || query.get('state') !== 'fake-state') {
        throw new ActionError('timeout', 'Nobody finished the sign-in in time.', 409)
      }
      return request.handle(query)
    },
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
  const secrets = opts.secrets ?? new Map<string, string>()
  const blobs = opts.blobs ?? new Map<string, Uint8Array>()
  const opened: string[] = []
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
    secrets: fakeSecrets(secrets, mode),
    blobs: fakeBlobs(blobs),
    loopback: fakeLoopback(opts.loopback, opened, mode),
    alerts: fakeAlerts(mode, opts, raised, resolved),
    mode: () => mode,
    dataHome: opts.dataHome ?? null,
    legacyRoot: opts.legacyRoot ?? null,
    legacyDocuments: opts.legacyDocuments ?? null,
  }
  return {
    ctx,
    job: { ...ctx, scheduledFor: now },
    emitted,
    asked,
    files,
    secrets,
    blobs,
    opened,
    raised,
    resolved,
  }
}
