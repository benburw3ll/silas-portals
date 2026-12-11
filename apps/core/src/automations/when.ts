// When an automation fires and whether its conditions hold (#109). Pure: the time, the owner's
// time zone and location and the latest values are all parameters, so tests use a fake clock.
// Every doubt answers "no": a missing or old value, no location, a param with no value.
import type { AutomationCondition, AutomationSpec, OwnerLocation } from '@silas/sdk'
import { Cron } from 'croner'
import { addDays, dayKey } from '../time.ts'
import { resolve, UNSET } from './checks.ts'
import { sunIsUp, sunTimes } from './sun.ts'

/** The latest payload of a topic and when it was published (epoch ms). */
export interface Latest {
  payload: unknown
  at: number
}

/** A condition that asks a portal about now (ADR-0088): the engine asks, this file only compares. */
export type CheckCondition = Extract<AutomationCondition, { check: string }>
export const isCheck = (c: AutomationCondition): c is CheckCondition => 'check' in c

/** What a portal answered a check, or why there is no answer, in the owner's words. */
export type CheckAnswer = { ok: true; output: unknown } | { ok: false; why: string }

/** A check nobody asked: there is nothing to compare, so it is false. */
export const CHECK_NOT_ASKED = 'its portal was not asked'

export interface Situation {
  now: Date
  timeZone: string
  location: OwnerLocation | null
  values: Record<string, unknown>
  /** The trigger event's payload; none for a time trigger. */
  payload?: unknown
  latest: (topic: string) => Latest | undefined
  /** What each check was answered (ADR-0088); a check with no entry reads false. */
  answers?: ReadonlyMap<CheckCondition, CheckAnswer>
}

const CRON_DAYS: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 }

const clockOf = (v: unknown): { h: number; m: number } | null => {
  if (typeof v !== 'string' || !/^\d{2}:\d{2}$/.test(v)) return null
  return { h: Number(v.slice(0, 2)), m: Number(v.slice(3)) }
}

/** The minutes since midnight and the weekday ("mon") of `at` in `timeZone`. */
function local(at: Date, timeZone: string): { minutes: number; day: string } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    weekday: 'short',
  }).formatToParts(at)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  return {
    minutes: Number(get('hour')) * 60 + Number(get('minute')),
    day: get('weekday').toLowerCase().slice(0, 3),
  }
}

/**
 * The first time a schedule, `at` or sun trigger fires strictly after `after`, or null: an
 * event trigger, no location for a sun trigger, or a param with no value.
 */
export function nextTime(
  trigger: AutomationSpec['trigger'],
  values: Record<string, unknown>,
  after: Date,
  timeZone: string,
  location: OwnerLocation | null,
): Date | null {
  if ('schedule' in trigger) {
    return new Cron(trigger.schedule, { paused: true, timezone: timeZone }).nextRun(after)
  }
  if ('at' in trigger) {
    const clock = clockOf(resolve(trigger.at, values))
    if (clock === null) return null
    const days =
      trigger.days === undefined ? '*' : trigger.days.map((d) => CRON_DAYS[d] ?? 0).join(',')
    const pattern = `${String(clock.m)} ${String(clock.h)} * * ${days}`
    return new Cron(pattern, { paused: true, timezone: timeZone }).nextRun(after)
  }
  if ('sun' in trigger) {
    if (location === null) return null
    const offset = trigger.offsetMinutes === undefined ? 0 : resolve(trigger.offsetMinutes, values)
    if (typeof offset !== 'number') return null
    const first = dayKey(after, timeZone)
    for (let i = -1; i <= 2; i++) {
      const times = sunTimes(addDays(first, i), location)
      const at = trigger.sun === 'sunrise' ? times.sunrise : times.sunset
      if (at === null) continue
      const t = at.getTime() + offset * 60_000
      if (t > after.getTime()) return new Date(t)
    }
    return null
  }
  return null
}

/** A dot path into a payload; undefined when it isn't there. */
function at(payload: unknown, path: string): unknown {
  let v = payload
  for (const part of path.split('.')) {
    if (typeof v !== 'object' || v === null || Array.isArray(v) || !Object.hasOwn(v, part)) {
      return undefined
    }
    v = (v as Record<string, unknown>)[part]
  }
  return v
}

/** Compares a payload's value with a condition's. Anything unknown or ill-typed is false. */
export function compare(op: string, actual: unknown, wanted: unknown): boolean {
  if (actual === undefined || wanted === UNSET) return false
  if (op === 'in') return Array.isArray(wanted) && wanted.some((w) => w === actual)
  if (Array.isArray(wanted)) return false
  if (op === 'eq') return actual === wanted
  if (op === 'ne') return actual !== wanted
  if (typeof actual !== 'number' || typeof wanted !== 'number') return false
  if (op === 'lt') return actual < wanted
  if (op === 'lte') return actual <= wanted
  if (op === 'gt') return actual > wanted
  if (op === 'gte') return actual >= wanted
  return false
}

/**
 * One condition read in a situation: whether it holds, the value it read (a payload's or a
 * latest value's field, the local time or day, the sun) and, for a latest value, its age. The
 * engine uses only `holds`; the dry run (#158) shows the rest to the admin, never logs it.
 */
export interface Reading {
  holds: boolean
  /** Undefined when there was nothing to read. */
  value?: unknown
  ageSeconds?: number
  /**
   * Why it is false when there was nothing to compare, in the owner's words (#812): "no such
   * event yet", "no location set".
   */
  why?: string
}

/** A condition's event that hasn't come: no trigger payload, or no latest of its topic. */
export const NO_EVENT_YET = 'no such event yet'

/**
 * A check's answer compared (ADR-0088). No answer, a refused one, or nothing at its path is false.
 */
export function readCheck(
  c: CheckCondition,
  answer: CheckAnswer | undefined,
  values: Record<string, unknown>,
): Reading {
  if (answer === undefined) return { holds: false, why: CHECK_NOT_ASKED }
  if (!answer.ok) return { holds: false, why: answer.why }
  const value = at(answer.output, c.path)
  return { holds: compare(c.op, value, resolve(c.value, values)), value }
}

export function readCondition(c: AutomationCondition, s: Situation): Reading {
  if (isCheck(c)) return readCheck(c, s.answers?.get(c), s.values)
  if ('payload' in c) {
    if (s.payload === undefined) return { holds: false, why: NO_EVENT_YET }
    const value = at(s.payload, c.payload)
    return { holds: compare(c.op, value, resolve(c.value, s.values)), value }
  }
  if ('latest' in c) {
    const latest = s.latest(c.latest)
    if (latest === undefined) return { holds: false, why: NO_EVENT_YET }
    const age = s.now.getTime() - latest.at
    const value = at(latest.payload, c.path)
    const ageSeconds = Math.round(age / 1000)
    if (c.maxAgeMinutes !== undefined && age > c.maxAgeMinutes * 60_000) {
      const n = c.maxAgeMinutes
      const why = `the latest is over ${String(n)} minute${n === 1 ? '' : 's'} old`
      return { holds: false, value, ageSeconds, why }
    }
    return { holds: compare(c.op, value, resolve(c.value, s.values)), value, ageSeconds }
  }
  if ('between' in c) {
    const from = clockOf(resolve(c.between[0], s.values))
    const to = clockOf(resolve(c.between[1], s.values))
    const { minutes } = local(s.now, s.timeZone)
    const value = `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
    if (from === null || to === null) return { holds: false, value, why: 'a param has no value' }
    const a = from.h * 60 + from.m
    const b = to.h * 60 + to.m
    // The same two times are an empty range, as they always were for a rule: reading them as the
    // whole day (as `inTimeRange` in time.ts does) would start a saved rule running by itself.
    if (a === b) {
      return { holds: false, value, why: 'the two times are the same: the range is empty' }
    }
    return { holds: a < b ? minutes >= a && minutes < b : minutes >= a || minutes < b, value }
  }
  if ('days' in c) {
    const { day } = local(s.now, s.timeZone)
    return { holds: (c.days as readonly string[]).includes(day), value: day }
  }
  if (s.location === null) return { holds: false, why: 'no location set' }
  const up = sunIsUp(s.now, s.location, s.timeZone)
  return { holds: up === (c.sun === 'up'), value: up ? 'up' : 'down' }
}

/**
 * Whether a wait's match (ADR-0068) holds on the awaited event's payload: read like a `latest`
 * condition, with the params as they apply now.
 */
export const matchHolds = (
  m: { path: string; op: string; value: unknown },
  payload: unknown,
  values: Record<string, unknown>,
): boolean => compare(m.op, at(payload, m.path), resolve(m.value, values))

/**
 * Whether every condition that can be read here holds now. A check is left out: the engine asks
 * its portal afterwards, once the limits pass, and reads the answer with `readCondition`.
 */
export const conditionsHold = (spec: AutomationSpec, s: Situation): boolean =>
  spec.conditions.every((c) => isCheck(c) || readCondition(c, s).holds)
