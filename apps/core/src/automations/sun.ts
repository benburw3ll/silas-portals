// Sunrise and sunset for automations (#109), computed here with NOAA's solar equations (the ones
// behind its solar calculator): no network and no dependency. Good to a minute or two away from
// the poles, which is all a "sunset → lights on" automation needs. Times are instants; the owner's
// time zone only picks which calendar day "today" is.
import type { OwnerLocation } from '@silas/sdk'
import { dayKey } from '../time.ts'

export interface SunTimes {
  /** Null when the sun doesn't rise or set that day (near the poles). */
  sunrise: Date | null
  sunset: Date | null
  /** Set when the sun stays up ("day") or down ("night") all day. */
  polar: 'day' | 'night' | null
}

const rad = (deg: number): number => (deg * Math.PI) / 180
const deg = (r: number): number => (r * 180) / Math.PI

/** The sun's declination (degrees) and the equation of time (minutes) at Julian century `t`. */
function sunPosition(t: number): { declination: number; eqTime: number } {
  const l0 = (280.46646 + t * (36000.76983 + t * 0.0003032)) % 360
  const m = 357.52911 + t * (35999.05029 - 0.0001537 * t)
  const e = 0.016708634 - t * (0.000042037 + 0.0000001267 * t)
  const center =
    Math.sin(rad(m)) * (1.914602 - t * (0.004817 + 0.000014 * t)) +
    Math.sin(rad(2 * m)) * (0.019993 - 0.000101 * t) +
    Math.sin(rad(3 * m)) * 0.000289
  const omega = 125.04 - 1934.136 * t
  const lambda = l0 + center - 0.00569 - 0.00478 * Math.sin(rad(omega))
  const obliquity0 = 23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60
  const obliquity = obliquity0 + 0.00256 * Math.cos(rad(omega))
  const declination = deg(Math.asin(Math.sin(rad(obliquity)) * Math.sin(rad(lambda))))
  const y = Math.tan(rad(obliquity / 2)) ** 2
  const eqTime =
    4 *
    deg(
      y * Math.sin(2 * rad(l0)) -
        2 * e * Math.sin(rad(m)) +
        4 * e * y * Math.sin(rad(m)) * Math.cos(2 * rad(l0)) -
        0.5 * y * y * Math.sin(4 * rad(l0)) -
        1.25 * e * e * Math.sin(2 * rad(m)),
    )
  return { declination, eqTime }
}

/** Julian centuries since J2000 at `ms` (epoch ms). */
const century = (ms: number): number => (ms / 86_400_000 + 2440587.5 - 2451545) / 36525

/**
 * Sunrise and sunset on `day` (YYYY-MM-DD) at `location`: the upper edge of the sun at the
 * horizon, with the usual refraction (90.833°). Two passes, the second at the first's times.
 */
export function sunTimes(day: string, location: OwnerLocation): SunTimes {
  const { lat, lon } = location
  // Solar noon of that day at that longitude, roughly, as the first guess.
  const noonGuess = Date.parse(`${day}T12:00:00Z`) - (lon / 360) * 86_400_000
  const midnight = Date.parse(`${day}T00:00:00Z`)
  const event = (sign: -1 | 1, guess: number): number | 'day' | 'night' => {
    let at = guess
    for (let pass = 0; pass < 2; pass++) {
      const { declination, eqTime } = sunPosition(century(at))
      const cosHa =
        Math.cos(rad(90.833)) / (Math.cos(rad(lat)) * Math.cos(rad(declination))) -
        Math.tan(rad(lat)) * Math.tan(rad(declination))
      if (cosHa > 1) return 'night'
      if (cosHa < -1) return 'day'
      const ha = deg(Math.acos(cosHa))
      const minutes = 720 - 4 * lon - eqTime + sign * 4 * ha
      at = midnight + minutes * 60_000
    }
    return at
  }
  const rise = event(-1, noonGuess)
  const set = event(1, noonGuess)
  if (typeof rise !== 'number' || typeof set !== 'number') {
    const polar = typeof rise === 'string' ? rise : (set as 'day' | 'night')
    return { sunrise: null, sunset: null, polar }
  }
  return { sunrise: new Date(rise), sunset: new Date(set), polar: null }
}

/** Sunrise and sunset on the owner's calendar day of `at`. */
export const sunTimesOn = (at: Date, location: OwnerLocation, timeZone: string): SunTimes =>
  sunTimes(dayKey(at, timeZone), location)

/** Whether the sun is up at `at`, from that day's sunrise to its sunset. */
export function sunIsUp(at: Date, location: OwnerLocation, timeZone: string): boolean {
  const { sunrise, sunset, polar } = sunTimesOn(at, location, timeZone)
  if (polar !== null) return polar === 'day'
  if (sunrise === null || sunset === null) return false
  return at.getTime() >= sunrise.getTime() && at.getTime() < sunset.getTime()
}
