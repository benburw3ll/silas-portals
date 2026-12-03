// Time-sortable ids (ADR-0020 rule 4): the one helper every new table's ids come from.

/**
 * A UUIDv7 (RFC 9562) whose time is `at`: its first 48 bits are `at` in milliseconds, so ids sort
 * by that time, and the rest is random. Give `at` when a row is made after the moment it records,
 * as a backfilled event is, so it sorts by when it happened.
 */
export function uuidv7(at: Date = new Date()): string {
  const b = new Uint8Array(16)
  crypto.getRandomValues(b)
  let ms = Math.max(0, at.getTime())
  for (let i = 5; i >= 0; i--) {
    b[i] = ms % 256
    ms = Math.floor(ms / 256)
  }
  b[6] = 0x70 | ((b[6] ?? 0) & 0x0f)
  b[8] = 0x80 | ((b[8] ?? 0) & 0x3f)
  const hex = [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
