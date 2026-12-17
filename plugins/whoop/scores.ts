// WHOOP's three scores as the console tile's rings and the daily line say them (ADR-0048): sleep,
// recovery and strain from a stored snapshot, in the order WHOOP's own app shows them. Shared by
// the server (the glance hook, the daily line) and the widget (the zones' tones). The average
// bedtime is worded here too, so the tile and the body can't differ. No server code.
import type { GlanceTone, RingsGlance } from '@silas/sdk'
import { changeText, clockText } from './bedtimes.ts'
import type { Data, Snapshot } from './contract.ts'

/** The rings view's id (manifest.ts). */
export const RINGS_VIEW = 'rings'
/** WHOOP's top day strain, which a strain ring is a fraction of. */
const MAX_STRAIN = 21

/** v0.1's recovery zones: green from 67, yellow from 34, red below. */
export function recoveryTone(score: number | null): GlanceTone {
  if (score === null) return 'neutral'
  if (score >= 67) return 'good'
  if (score >= 34) return 'warn'
  return 'bad'
}

/** WHOOP's sleep performance bands: optimal from 85, sufficient from 70, poor below. */
function sleepTone(pct: number | null): GlanceTone {
  if (pct === null) return 'neutral'
  if (pct >= 85) return 'good'
  if (pct >= 70) return 'warn'
  return 'bad'
}

/** The data a snapshot shows: its own, or the last good data a failing fetch kept. */
export function dataOf(snap: Snapshot | null): Data | null {
  if (snap === null) return null
  if (snap.status === 'ok') return snap
  return 'last_good' in snap ? (snap.last_good ?? null) : null
}

const pct = (v: number | null) => (v === null ? '--' : `${v.toFixed(0)}%`)

/** The 7-day average bedtime as "11:42 PM", or null when WHOOP has no night to average. */
export function bedtimeText(data: Data | null): string | null {
  const average = data?.bedtime?.average ?? null
  return average === null ? null : clockText(average)
}

/**
 * The three rings, and the average bedtime as their note, with how many minutes `earlier` it is than
 * the week before once there are two weeks to compare; no ring without any score yet.
 */
export function ringsOf(data: Data | null, earlier: number | null = null): RingsGlance {
  if (data === null) return { rings: [] }
  const sleep = data.sleep.performance_pct
  const recovery = data.recovery.score
  const strain = data.strain.day_strain
  if (sleep === null && recovery === null && strain === null) return { rings: [] }
  const bedtime = bedtimeText(data)
  return {
    ...(bedtime === null
      ? {}
      : {
          note: `Avg bedtime ${bedtime}${earlier === null ? '' : `, ${changeText(earlier)}`}`,
        }),
    rings: [
      {
        label: 'Sleep',
        value: pct(sleep),
        fraction: sleep === null ? null : sleep / 100,
        tone: sleepTone(sleep),
      },
      {
        label: 'Recovery',
        value: pct(recovery),
        fraction: recovery === null ? null : recovery / 100,
        tone: recoveryTone(recovery),
      },
      {
        label: 'Strain',
        value: strain === null ? '--' : strain.toFixed(1),
        fraction: strain === null ? null : strain / MAX_STRAIN,
        tone: strain === null ? 'neutral' : 'info',
      },
    ],
  }
}

/** "Sleep 82%, recovery 64%, strain 9.1." with the scores it has; null with none. */
export function scoresLine(data: Data | null): string | null {
  const parts = ringsOf(data)
    .rings.filter((r) => r.value !== '--')
    .map((r) => `${r.label.toLowerCase()} ${r.value}`)
  if (parts.length === 0) return null
  const line = parts.join(', ')
  return `${line.charAt(0).toUpperCase()}${line.slice(1)}.`
}
