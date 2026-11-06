// "Silas is back" (#195): after a start, one plain line over the alert path (ADR-0015, as ADR-0022
// asks) when the owner might have noticed the gap. It goes out on the first start of a new build,
// naming the build and any portal that is new, and after downtime longer than the alert's
// `downtimeMinutes` (5 by default). A quick restart, and every run from source ("dev"), stay
// silent. A start that is both says both in one message. No AI writes it.
//
// Downtime is read from the "last alive" record: one `settings` row (owner "core", key "alive")
// that core writes at start, once a minute (the `core.alive` job) and on a clean stop. It also
// keeps the portals the last start loaded, so the next new build can name the new ones.
//
// A known gap, accepted: the build start is recorded before the line goes out, and the line waits
// for the poller. If core exits in between, the next start is no longer the first on this build,
// so that build's line is lost (a long gap still gets one).
import { defineAlert, type AlertStatus, type PluginAlerts } from '@silas/sdk'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import type { BuildStart } from '../build-start.ts'
import type { Db } from '../db/client.ts'
import { settings } from '../db/schema/core.ts'
import type { ScheduledJob } from '../jobs/scheduler.ts'
import type { Logger } from '../log.ts'
import { DEV_BUILD } from '../version.ts'
import type { TelegramStatus } from './service.ts'
import type { TelegramStore } from './store.ts'

/** Core's own alert: its switch and threshold show beside the portals' alerts in the hub. */
export const BACK_ALERT = defineAlert({
  name: 'core.back',
  title: 'Back online',
  description:
    'One line after core starts on a new build, or after it was down longer than the threshold.',
  options: z.object({
    downtimeMinutes: z
      .number()
      .int()
      .min(1)
      .max(24 * 60)
      .default(5),
  }),
})

/** The last time this home's core was known to run, and the portals it had loaded. */
export interface Alive {
  at: string
  plugins: string[]
}

const ROW = { owner: 'core', key: 'alive' } as const

/** The record, read leniently: one that doesn't fit counts as none. */
export async function readAlive(db: Db): Promise<Alive | null> {
  const [row] = await db.orm
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.owner, ROW.owner), eq(settings.key, ROW.key)))
  const v = row?.value as { at?: unknown; plugins?: unknown } | undefined
  if (typeof v?.at !== 'string' || Number.isNaN(Date.parse(v.at))) return null
  const plugins = Array.isArray(v.plugins)
    ? v.plugins.filter((p): p is string => typeof p === 'string')
    : []
  return { at: v.at, plugins }
}

export async function writeAlive(db: Db, alive: Alive): Promise<void> {
  const value = alive
  await db.orm
    .insert(settings)
    .values({ ...ROW, value, updatedAt: alive.at })
    .onConflictDoUpdate({
      target: [settings.owner, settings.key],
      set: { value, updatedAt: alive.at },
    })
}

/** The job that keeps the record fresh while core runs: once a minute, logged at debug. */
export function aliveJob(deps: { db: Db; plugins: readonly string[] }): ScheduledJob {
  return {
    name: 'core.alive',
    description:
      'Notes once a minute that core is running, so a start can tell how long it was down.',
    schedule: '* * * * *',
    catchUp: false,
    timeoutMs: 10_000,
    quiet: true,
    run: () => writeAlive(deps.db, { at: new Date().toISOString(), plugins: [...deps.plugins] }),
  }
}

/** A gap in plain words: minutes, hours or days. */
function span(ms: number): string {
  const minutes = Math.round(ms / 60_000)
  if (minutes < 90) return `${String(minutes)} minutes`
  const hours = Math.round(minutes / 60)
  if (hours < 48) return `${String(hours)} hours`
  return `${String(Math.round(hours / 24))} days`
}

/**
 * The line to send for this start, or null when it should stay silent: a run from source, or a
 * start on the same build after a short gap.
 */
export function backLine(input: {
  name: string
  build: BuildStart
  previous: Alive | null
  plugins: readonly string[]
  now: Date
  thresholdMs: number
}): string | null {
  const { name, build, previous, plugins, now, thresholdMs } = input
  if (build.id === DEV_BUILD.id) return null
  const downMs = previous === null ? null : now.getTime() - Date.parse(previous.at)
  const longGap = downMs !== null && downMs > thresholdMs
  if (!build.firstStartOnThisBuild && !longGap) return null
  const away = longGap ? ` after ${span(downMs)} away` : ''
  let line = build.firstStartOnThisBuild
    ? `${name} is back through the portal, on build ${build.id}${away}.`
    : `${name} is back through the portal${away} (build ${build.id}).`
  // On the very first record there is nothing to compare with, so no portal is new.
  const fresh = previous === null ? [] : plugins.filter((p) => !previous.plugins.includes(p))
  if (build.firstStartOnThisBuild && fresh.length > 0) {
    line += ` New portal${fresh.length === 1 ? '' : 's'}: ${fresh.join(', ')}.`
  }
  return line
}

export interface BackDeps {
  name: () => string
  build: BuildStart
  /** The record as it was before this start wrote its own. */
  previous: Alive | null
  plugins: readonly string[]
  now: Date
  /** ctx.alerts for "core". */
  alerts: PluginAlerts
  telegram: { status(): TelegramStatus }
  store: TelegramStore
  log: Logger
  /** Aborted when core stops: the wait ends and nothing is sent. */
  signal: AbortSignal
  /** How long the poller must hold `polling` before the line goes out, if no poll came back yet. */
  settleMs?: number
  /** How often the wait looks at the poller. */
  tickMs?: number
  /** How long the wait lasts before it gives up and logs it. */
  giveUpMs?: number
}

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        resolve()
      },
      { once: true },
    )
  })

/**
 * Says Silas is back, when this start calls for it, once the poller is up. Never throws, never
 * blocks the start (core calls it without waiting) and sends at most one message. What it did is
 * one log line; the status is returned for tests ("silent" when there was nothing to say).
 */
export async function sayBack(deps: BackDeps): Promise<AlertStatus | 'silent' | 'gave-up'> {
  const log = deps.log.child({ component: 'back' })
  try {
    const { downtimeMinutes } = await deps.alerts.options(BACK_ALERT)
    const text = backLine({
      name: deps.name(),
      build: deps.build,
      previous: deps.previous,
      plugins: deps.plugins,
      now: deps.now,
      thresholdMs: downtimeMinutes * 60_000,
    })
    if (text === null) return 'silent'
    const { mode, chatId } = await deps.store.get()
    if (mode !== 'on' || chatId === null) {
      log.info('core is back, but Telegram is off or has no chat, so nothing was sent')
      return 'no-telegram'
    }
    if (!(await pollerUp(deps))) {
      if (!deps.signal.aborted)
        log.info('core is back, but the poller never came up, so nothing was sent')
      return 'gave-up'
    }
    // A line an earlier start held for quiet hours, or retried, stays open once it went (#209).
    await deps.alerts.resolve(BACK_ALERT, 'start')
    // Silent: news, not a call to act, and it often lands at night after an install (#194).
    const status = await deps.alerts.raise(BACK_ALERT, 'start', { text, silent: true })
    // Nothing to answer: resolved at once, so the next start can raise it again. One held for
    // quiet hours, or waiting for its retry, is left to go first.
    if (status === 'sent') await deps.alerts.resolve(BACK_ALERT, 'start')
    log.info({ status, build: deps.build.id }, 'said core is back')
    return status
  } catch (err) {
    log.warn({ err }, "couldn't say core is back")
    return 'failed'
  }
}

/** What waiting for the poller needs: its status, the stop, and the waits (tests shorten them). */
export type PollerWait = Pick<BackDeps, 'telegram' | 'signal' | 'settleMs' | 'tickMs' | 'giveUpMs'>

/** Waits until a poll came back, or the poller has held `polling` for a moment. */
export async function pollerUp(deps: PollerWait): Promise<boolean> {
  const settle = deps.settleMs ?? 5_000
  const tick = deps.tickMs ?? 1_000
  const until = Date.now() + (deps.giveUpMs ?? 30 * 60_000)
  while (!deps.signal.aborted && Date.now() < until) {
    const s = deps.telegram.status()
    if (s.state === 'off' || s.state === 'stopped') return false
    if (s.lastPollAt !== null) return true
    const since = s.stateSince === null ? Date.now() : Date.parse(s.stateSince)
    if (s.state === 'polling' && s.failures === 0 && Date.now() - since >= settle) return true
    await pause(tick, deps.signal)
  }
  return false
}
