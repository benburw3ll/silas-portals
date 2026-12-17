// v0.1's WHOOP snapshot (widgets\whoop\whoop-lib.ps1: WFetch, WHistory, WPaged), ported line
// for line so the plugin makes the same latest.json from the same API answers. The golden tests
// run synthetic API answers through both and compare. Deliberate differences, all in the README:
// - where v0.1 writes `{}` for a missing rounded value (PowerShell's `$(if …)` yields nothing),
//   this writes null;
// - updated_at is UTC ISO instead of local time with an offset.
// The average bedtime is not v0.1's: it comes from the cycles the history already reads.
import { z } from 'zod'
import { newest, weekTo, type Night } from '../bedtimes.ts'
import type { Bedtime, Data } from '../contract.ts'

type HistoryDay = Data['history'][number]

export const STRESS_NOTE =
  'WHOOP Stress Monitor (0-3) is not exposed by the WHOOP developer API v2; no stress endpoint or field exists.'

/**
 * PowerShell's [math]::Round(value, digits) on Windows PowerShell 5.1 (.NET Framework): scale,
 * round half to even, scale back, with the same double arithmetic.
 */
export function roundHalfEven(value: number, digits: number): number {
  const power = 10 ** digits
  const scaled = value * power
  const floor = Math.floor(scaled)
  const diff = scaled - floor
  let whole: number
  if (diff > 0.5) whole = floor + 1
  else if (diff < 0.5) whole = floor
  else whole = floor % 2 === 0 ? floor : floor + 1
  return whole / power
}

const num = z.number().nullish()
const str = z.string().nullish()

const RecoveryRecord = z.looseObject({
  cycle_id: z.union([z.number(), z.string()]).nullish(),
  created_at: str,
  score_state: str,
  score: z
    .looseObject({
      recovery_score: num,
      resting_heart_rate: num,
      hrv_rmssd_milli: num,
      spo2_percentage: num,
      skin_temp_celsius: num,
    })
    .nullish(),
})
type RecoveryRecord = z.infer<typeof RecoveryRecord>

const CycleRecord = z.looseObject({
  id: z.union([z.number(), z.string()]).nullish(),
  start: z.string(),
  end: str,
  timezone_offset: str,
  score_state: str,
  score: z
    .looseObject({ strain: num, kilojoule: num, average_heart_rate: num, max_heart_rate: num })
    .nullish(),
})
type CycleRecord = z.infer<typeof CycleRecord>

const SleepRecord = z.looseObject({
  cycle_id: z.union([z.number(), z.string()]).nullish(),
  nap: z.boolean().nullish(),
  start: str,
  end: str,
  score_state: str,
  score: z
    .looseObject({
      stage_summary: z
        .looseObject({
          total_light_sleep_time_milli: num,
          total_slow_wave_sleep_time_milli: num,
          total_rem_sleep_time_milli: num,
        })
        .nullish(),
      sleep_performance_percentage: num,
      sleep_efficiency_percentage: num,
      respiratory_rate: num,
    })
    .nullish(),
})

const page = <T extends z.ZodType>(record: T) =>
  z.looseObject({ records: z.array(record).nullish(), next_token: str })

/** Reads one API path (with its query) and returns the parsed JSON. */
export type WhoopGet = (path: string) => Promise<unknown>

/** [uri]::EscapeDataString: RFC 3986, so !'()* are escaped too. */
const escapeData = (s: string) =>
  encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)

/** WPaged: pages of 25 until there is no next page or at least `n` records. */
async function paged<T extends z.ZodType>(
  get: WhoopGet,
  path: string,
  n: number,
  record: T,
): Promise<z.infer<T>[]> {
  const out: z.infer<T>[] = []
  let next: string | null = null
  do {
    const query: string =
      path +
      (path.includes('?') ? '&' : '?') +
      'limit=25' +
      (next === null ? '' : `&nextToken=${escapeData(next)}`)
    const r = page(record).parse(await get(query))
    out.push(...(r.records ?? []))
    next = r.next_token ?? null
  } while (next !== null && next !== '' && out.length < n)
  return out
}

/** [TimeSpan]::Parse on WHOOP's "-03:00" or "+05:30" (after v0.1 drops a leading "+"). */
function offsetMinutes(offset: string | null | undefined): number {
  const m = /^\s*(-)?\+?(\d{1,2}):(\d{2})(?::(\d{2}))?\s*$/.exec(offset ?? '')
  if (m === null) return 0
  const minutes = Number(m[2]) * 60 + Number(m[3]) + Number(m[4] ?? 0) / 60
  return m[1] === '-' ? -minutes : minutes
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
/**
 * How far into a cycle its day is woken into (#1296): WHOOP starts a cycle at sleep onset, so its
 * local start plus 12 hours falls on the day the owner wakes into, whichever side of midnight
 * the night began (22:40 and 00:30 both give the morning after).
 */
const WAKE_MS = 12 * 3_600_000
const dayOf = (d: Date) => d.toISOString().slice(0, 10)
const weekdayOf = (d: Date) => WEEKDAYS[d.getUTCDay()] ?? ''

/** `$(if ($x.score) { [math]::Round(...) })`: null when there's no score; $null counts as 0. */
const roundIf = (present: unknown, value: number | null | undefined, digits: number) =>
  present === null || present === undefined ? null : roundHalfEven(value ?? 0, digits)

const DAY_MS = 86_400_000
const MINUTE_MS = 60_000

/** A cycle's start on the owner's clock that night, as a UTC date that reads as local time. */
const localStart = (c: CycleRecord) =>
  new Date(Date.parse(c.start) + offsetMinutes(c.timezone_offset) * MINUTE_MS)

const recentStart = (now: Date) => new Date(now.getTime() - 9 * DAY_MS).toISOString()

/** The last 9 days' cycles, which the history and the average bedtime are both made from. */
export const recentCycles = (get: WhoopGet, now: Date): Promise<CycleRecord[]> =>
  paged(get, `/v2/cycle?start=${recentStart(now)}`, 12, CycleRecord)

/** How far back whoop.pastNights reads, and the most cycles it takes: a year, with room for naps. */
const PAST_DAYS = 365
const PAST_CYCLES = 500

/** The past year's nights, for whoop.pastNights: about 15 pages of cycles. */
export async function pastNights(get: WhoopGet, now: Date): Promise<Night[]> {
  const start = new Date(now.getTime() - PAST_DAYS * DAY_MS).toISOString()
  return nightsOf(await paged(get, `/v2/cycle?start=${start}`, PAST_CYCLES, CycleRecord))
}

/**
 * The nights in `cycles`, oldest first. A cycle starts at sleep onset, so its local start is the
 * bedtime, to the minute. Nights are told apart by the day woken into, as `day` is: one at 00:30
 * and the next at 23:30 start on one date and are two nights. Two cycles on one such day (a nap
 * read as a cycle) count once, by the later one, as whoop_days does.
 */
export function nightsOf(cycles: readonly CycleRecord[]): Night[] {
  const nights = new Map<string, Night>()
  const byStart = [...cycles].sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
  for (const c of byStart) {
    const local = localStart(c)
    if (Number.isNaN(local.getTime())) continue
    const date = dayOf(new Date(local.getTime() + WAKE_MS))
    nights.set(date, { date, bedtime: local.toISOString().slice(11, 16) })
  }
  return [...nights.values()].sort((a, b) => a.date.localeCompare(b.date))
}

/** The average time the owner fell asleep over the 7 nights ending on the newest. */
export function bedtimeOf(nights: readonly Night[]): Bedtime {
  const to = newest(nights)
  return to === null ? { average: null, nights: 0 } : weekTo(nights, to)
}

/** WHistory: the 7 days ending on the newest cycle's day, from 9 days of cycles and recoveries. */
export async function history(
  get: WhoopGet,
  now: Date,
  cycles: readonly CycleRecord[],
): Promise<HistoryDay[]> {
  const recoveries = await paged(get, `/v2/recovery?start=${recentStart(now)}`, 12, RecoveryRecord)
  const byCycle = new Map<string, RecoveryRecord>()
  for (const r of recoveries) byCycle.set(String(r.cycle_id ?? ''), r)

  const days: HistoryDay[] = [...cycles]
    .sort((a: CycleRecord, b: CycleRecord) => Date.parse(a.start) - Date.parse(b.start))
    .map((c) => {
      const local = localStart(c)
      const r = byCycle.get(String(c.id ?? ''))
      return {
        date: dayOf(local),
        weekday: weekdayOf(local),
        cycle_id: c.id ?? null,
        recovery: r?.score?.recovery_score ?? null,
        strain: roundIf(c.score, c.score?.strain, 1),
        hrv_ms: roundIf(r?.score, r?.score?.hrv_rmssd_milli, 1),
        resting_hr: r?.score?.resting_heart_rate ?? null,
        // Not v0.1's: the day woken into, which whoop_days keys a day by (server/days.ts).
        day: dayOf(new Date(local.getTime() + WAKE_MS)),
      }
    })
  const last = days.at(-1)
  if (last === undefined) return []
  const byDate = new Map(days.map((d) => [d.date, d]))
  const lastDay = Date.parse(`${last.date}T00:00:00Z`)
  return Array.from({ length: 7 }, (_, k) => {
    const d = new Date(lastDay - (6 - k) * DAY_MS)
    const key = dayOf(d)
    return (
      byDate.get(key) ?? {
        date: key,
        weekday: weekdayOf(d),
        cycle_id: null,
        recovery: null,
        strain: null,
        hrv_ms: null,
        resting_hr: null,
      }
    )
  })
}

/**
 * WFetch's snapshot, once the token is good: latest recovery, cycle and main sleep, and history.
 * Beside it, the nights of the cycles it read, which whoop_days keeps (server/nights.ts).
 */
export async function snapshot(get: WhoopGet, now: Date): Promise<{ data: Data; nights: Night[] }> {
  const rec = page(RecoveryRecord).parse(await get('/v2/recovery?limit=1')).records?.[0]
  const cyc = page(CycleRecord).parse(await get('/v2/cycle?limit=1')).records?.[0]
  const sleeps = page(SleepRecord).parse(await get('/v2/activity/sleep?limit=5')).records ?? []
  const sl = sleeps.find((s) => s.nap !== true)
  const stages = sl?.score?.stage_summary
  const hours =
    stages === null || stages === undefined
      ? null
      : roundHalfEven(
          ((stages.total_light_sleep_time_milli ?? 0) +
            (stages.total_slow_wave_sleep_time_milli ?? 0) +
            (stages.total_rem_sleep_time_milli ?? 0)) /
            3_600_000,
          2,
        )
  const cycles = await recentCycles(get, now)
  const nights = nightsOf(cycles)
  const data: Data = {
    status: 'ok',
    updated_at: now.toISOString(),
    recovery: {
      score: rec?.score?.recovery_score ?? null,
      hrv_ms: roundIf(rec?.score, rec?.score?.hrv_rmssd_milli, 1),
      resting_hr: rec?.score?.resting_heart_rate ?? null,
      spo2: rec?.score?.spo2_percentage ?? null,
      skin_temp_c: rec?.score?.skin_temp_celsius ?? null,
      score_state: rec?.score_state ?? null,
      cycle_id: rec?.cycle_id ?? null,
      created_at: rec?.created_at ?? null,
    },
    strain: {
      day_strain: roundIf(cyc?.score, cyc?.score?.strain, 1),
      kilojoule: cyc?.score?.kilojoule ?? null,
      avg_hr: cyc?.score?.average_heart_rate ?? null,
      max_hr: cyc?.score?.max_heart_rate ?? null,
      cycle_start: cyc?.start ?? null,
      cycle_end: cyc?.end ?? null,
      score_state: cyc?.score_state ?? null,
    },
    history: await history(get, now, cycles),
    stress: { available: false, score: null, note: STRESS_NOTE },
    sleep: {
      performance_pct: sl?.score?.sleep_performance_percentage ?? null,
      hours_slept: hours,
      efficiency_pct: roundIf(sl?.score, sl?.score?.sleep_efficiency_percentage, 1),
      respiratory_rate: sl?.score?.respiratory_rate ?? null,
      start: sl?.start ?? null,
      end: sl?.end ?? null,
      score_state: sl?.score_state ?? null,
      // Not v0.1's: the cycle the sleep opens, so whoop_days puts it on its own day (days.ts).
      cycle_id: sl?.cycle_id ?? null,
    },
    bedtime: bedtimeOf(nights),
  }
  return { data, nights }
}
