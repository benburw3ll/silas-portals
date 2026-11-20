// Writes the synthetic WHOOP API responses the golden tests run through the plugin; v0.1's
// PowerShell made the expected outputs from them before it was retired. Every value is made up.
// Run: node make-inputs.ts
// The numbers are chosen to catch porting mistakes: halves that PowerShell rounds to even, a
// day with no cycle, a cycle in another time zone, a cycle that starts the evening before its
// "day", two cycles on one day, a cycle still being scored, a nap before the main sleep, and a
// cycle list split over two pages.
import { writeFileSync } from 'node:fs'

const USER = 10001

interface CycleSpec {
  id: number
  start: string
  end: string | null
  offset: string
  strain: number | null
  kj?: number
}

const cycle = (c: CycleSpec) => ({
  id: c.id,
  user_id: USER,
  created_at: c.start,
  updated_at: c.end ?? c.start,
  start: c.start,
  end: c.end,
  timezone_offset: c.offset,
  score_state: c.strain === null ? 'PENDING_SCORE' : 'SCORED',
  score:
    c.strain === null
      ? null
      : {
          strain: c.strain,
          kilojoule: c.kj ?? 8123.4,
          average_heart_rate: 68,
          max_heart_rate: 171,
        },
})

const recovery = (cycleId: number, at: string, score: number, rhr: number, hrv: number) => ({
  cycle_id: cycleId,
  sleep_id: `00000000-0000-4000-8000-${String(cycleId).padStart(12, '0')}`,
  user_id: USER,
  created_at: at,
  updated_at: at,
  score_state: 'SCORED',
  score: {
    user_calibrating: false,
    recovery_score: score,
    resting_heart_rate: rhr,
    hrv_rmssd_milli: hrv,
    spo2_percentage: 96.25,
    skin_temp_celsius: 33.45,
  },
})

const HOUR = 3_600_000
const sleep = (id: string, start: string, end: string, nap: boolean, light: number) => ({
  id,
  cycle_id: 1009,
  v1_id: null,
  user_id: USER,
  created_at: end,
  updated_at: end,
  start,
  end,
  timezone_offset: '-03:00',
  nap,
  score_state: 'SCORED',
  score: {
    stage_summary: {
      total_in_bed_time_milli: 8 * HOUR,
      total_awake_time_milli: 0.5 * HOUR,
      total_no_data_time_milli: 0,
      total_light_sleep_time_milli: light,
      total_slow_wave_sleep_time_milli: 1.5 * HOUR,
      total_rem_sleep_time_milli: 1.75 * HOUR,
      sleep_cycle_count: 4,
      disturbance_count: 9,
    },
    sleep_needed: {
      baseline_milli: 8 * HOUR,
      need_from_sleep_debt_milli: 0,
      need_from_recent_strain_milli: 0,
      need_from_recent_nap_milli: 0,
    },
    respiratory_rate: 14.25,
    sleep_performance_percentage: 88,
    sleep_consistency_percentage: 71,
    sleep_efficiency_percentage: 91.25,
  },
})

const page = <T>(records: T[], next: string | null = null) => ({ records, next_token: next })

// Typical: newest first, as WHOOP sends them.
const cycles = [
  // Still being scored: no strain yet.
  cycle({ id: 1009, start: '2026-03-10T01:40:00.000Z', end: null, offset: '-03:00', strain: null }),
  cycle({
    id: 1008,
    start: '2026-03-09T02:10:00.000Z',
    end: '2026-03-10T01:40:00.000Z',
    offset: '-03:00',
    strain: 12.25,
  }),
  // Starts the evening before (local 03-07 22:30), so its day is 03-07.
  cycle({
    id: 1007,
    start: '2026-03-08T01:30:00.000Z',
    end: '2026-03-09T02:10:00.000Z',
    offset: '-03:00',
    strain: 10.75,
  }),
  // A second cycle on 03-07 (local): the later one wins.
  cycle({
    id: 1006,
    start: '2026-03-07T12:00:00.000Z',
    end: '2026-03-08T01:30:00.000Z',
    offset: '-03:00',
    strain: 3.05,
  }),
  // Abroad: +05:30.
  cycle({
    id: 1005,
    start: '2026-03-05T21:15:00.000Z',
    end: '2026-03-07T12:00:00.000Z',
    offset: '+05:30',
    strain: 15.05,
  }),
  // No cycle on 03-05.
  cycle({
    id: 1004,
    start: '2026-03-04T02:00:00.000Z',
    end: '2026-03-05T21:15:00.000Z',
    offset: '-03:00',
    strain: 9.45,
  }),
  cycle({
    id: 1003,
    start: '2026-03-03T02:20:00.000Z',
    end: '2026-03-04T02:00:00.000Z',
    offset: '-03:00',
    strain: 7.95,
  }),
  cycle({
    id: 1002,
    start: '2026-03-02T02:05:00.000Z',
    end: '2026-03-03T02:20:00.000Z',
    offset: '-03:00',
    strain: 18.65,
  }),
  cycle({
    id: 1001,
    start: '2026-03-01T01:50:00.000Z',
    end: '2026-03-02T02:05:00.000Z',
    offset: '-03:00',
    strain: 11.35,
  }),
]
const recoveries = [
  recovery(1009, '2026-03-10T09:40:00.000Z', 67, 52, 61.75),
  recovery(1008, '2026-03-09T09:10:00.000Z', 34, 58, 45.25),
  recovery(1007, '2026-03-08T09:30:00.000Z', 33, 59, 38.05),
  recovery(1006, '2026-03-07T17:00:00.000Z', 80, 50, 70.15),
  // 1005 has no recovery.
  recovery(1004, '2026-03-04T09:00:00.000Z', 66, 54, 55.55),
  recovery(1003, '2026-03-03T09:20:00.000Z', 91, 49, 80.45),
  recovery(1002, '2026-03-02T09:05:00.000Z', 12, 63, 29.95),
  recovery(1001, '2026-03-01T08:50:00.000Z', 50, 55, 50.5),
]

const typical = {
  latestRecovery: page(recoveries.slice(0, 1)),
  latestCycle: page(cycles.slice(0, 1)),
  sleeps: page([
    sleep(
      '00000000-0000-4000-8000-00000000a002',
      '2026-03-09T17:00:00.000Z',
      '2026-03-09T17:40:00.000Z',
      true,
      0.5 * HOUR,
    ),
    // 7.125 h asleep: PowerShell rounds it to even, 7.12.
    sleep(
      '00000000-0000-4000-8000-00000000a001',
      '2026-03-10T01:40:00.000Z',
      '2026-03-10T09:40:00.000Z',
      false,
      3.875 * HOUR,
    ),
  ]),
  // Two pages: the next token goes back as nextToken.
  cyclePages: [page(cycles.slice(0, 4), 'cycles-p2'), page(cycles.slice(4))],
  recoveryPages: [page(recoveries)],
}

// Nothing recorded yet.
const empty = {
  latestRecovery: page([]),
  latestCycle: page([]),
  sleeps: page([]),
  cyclePages: [page([])],
  recoveryPages: [page([])],
}

// The latest recovery and cycle are still being scored, and the only sleep is a nap.
const pendingRecovery = {
  ...recovery(1101, '2026-04-02T10:00:00.000Z', 0, 0, 0),
  score_state: 'PENDING_SCORE',
  score: null,
}
const pending = {
  latestRecovery: page([pendingRecovery]),
  latestCycle: page([
    cycle({
      id: 1101,
      start: '2026-04-02T02:00:00.000Z',
      end: null,
      offset: '-03:00',
      strain: null,
    }),
  ]),
  sleeps: page([
    sleep(
      '00000000-0000-4000-8000-00000000b001',
      '2026-04-01T17:00:00.000Z',
      '2026-04-01T17:30:00.000Z',
      true,
      0.4 * HOUR,
    ),
  ]),
  cyclePages: [
    page([
      cycle({
        id: 1101,
        start: '2026-04-02T02:00:00.000Z',
        end: null,
        offset: '-03:00',
        strain: null,
      }),
      cycle({
        id: 1100,
        start: '2026-04-01T02:10:00.000Z',
        end: '2026-04-02T02:00:00.000Z',
        offset: '-03:00',
        strain: 0.05,
      }),
    ]),
  ],
  recoveryPages: [page([pendingRecovery])],
}

const dir = new URL('./', import.meta.url)
for (const [name, api] of Object.entries({ typical, empty, pending })) {
  writeFileSync(new URL(`${name}.api.json`, dir), `${JSON.stringify(api, null, 2)}\n`)
}
