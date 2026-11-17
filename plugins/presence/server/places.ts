// Which named place a location fix falls in (#509): distance and radius decide, no AI. The fix
// and the places' centres are raw and settings: neither leaves this portal.

/** The Earth's mean radius in metres. */
const EARTH_M = 6_371_008.8

const rad = (deg: number) => (deg * Math.PI) / 180

/** The great-circle distance in metres between two points (haversine). */
export function distanceM(
  a: { lat: number; lon: number },
  b: { lat: number; lon: number },
): number {
  const dLat = rad(b.lat - a.lat)
  const dLon = rad(b.lon - a.lon)
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2
  return 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(h)))
}

export interface PlaceArea {
  id: string
  lat: number
  lon: number
  radiusM: number
}

/** The place the point is in: within its radius, the nearest centre when two overlap; or null. */
export function placeOf<P extends PlaceArea>(
  point: { lat: number; lon: number },
  areas: readonly P[],
): P | null {
  let best: { place: P; d: number } | null = null
  for (const place of areas) {
    const d = distanceM(point, place)
    if (d <= place.radiusM && (best === null || d < best.d)) best = { place, d }
  }
  return best?.place ?? null
}
