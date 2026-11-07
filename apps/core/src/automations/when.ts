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

export interface Situation {
  now: Date
  timeZone: string
  location: OwnerLocation | null
  values: Record<string, unknown>
  /** The trigger event's payload; none for a time trigger. */
  payload?: unknown
  latest: (topic: string) => Latest | undefined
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

function holds(c: AutomationCondition, s: Situation): boolean {
  if ('payload' in c) {
    if (s.payload === undefined) return false
    return compare(c.op, at(s.payload, c.payload), resolve(c.value, s.values))
  }
  if ('latest' in c) {
    const latest = s.latest(c.latest)
    if (latest === undefined) return false
    if (c.maxAgeMinutes !== undefined && s.now.getTime() - latest.at > c.maxAgeMinutes * 60_000) {
      return false
    }
    return compare(c.op, at(latest.payload, c.path), resolve(c.value, s.values))
  }
  if ('between' in c) {
    const from = clockOf(resolve(c.between[0], s.values))
    const to = clockOf(resolve(c.between[1], s.values))
    if (from === null || to === null) return false
    const a = from.h * 60 + from.m
    const b = to.h * 60 + to.m
    const { minutes } = local(s.now, s.timeZone)
    return a <= b ? minutes >= a && minutes < b : minutes >= a || minutes < b
  }
  if ('days' in c) {
    const { day } = local(s.now, s.timeZone)
    return (c.days as readonly string[]).includes(day)
  }
  if (s.location === null) return false
  return sunIsUp(s.now, s.location, s.timeZone) === (c.sun === 'up')
}

/** Whether every condition holds now. */
export const conditionsHold = (spec: AutomationSpec, s: Situation): boolean =>
  spec.conditions.every((c) => holds(c, s))
