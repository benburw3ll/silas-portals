// Time-sortable ids (ADR-0020 rule 4): the one helper every new table's ids come from.

/** The 74 bits after the time and the version (12 of rand_a, then 62 of rand_b). */
const B_BITS = 62n
const B_MASK = (1n << B_BITS) - 1n
/** A fresh draw leaves the top bit clear, so 2^73 ids fit in one millisecond (RFC 9562, 6.2). */
const FRESH_MASK = (1n << 73n) - 1n

// The last id's millisecond and random part, so the next id made in that millisecond follows it.
let lastMs = Number.NaN
let lastRandom = 0n

/** 73 random bits, from the platform's crypto (Node and the browser alike). */
function freshRandom(): bigint {
  const b = new Uint8Array(10)
  crypto.getRandomValues(b)
  return b.reduce((n, x) => (n << 8n) | BigInt(x), 0n) & FRESH_MASK
}

/**
 * A UUIDv7 (RFC 9562) whose time is `at`: its first 48 bits are `at` in milliseconds, so ids sort
 * by that time, and the rest is random. Give `at` when a row is made after the moment it records,
 * as a backfilled event is, so it sorts by when it happened. Ids made one after another in the
 * same millisecond sort in the order they were made (RFC 9562, 6.2, method 2: the random part of
 * the one before, plus one), so rows a fake clock gives one time keep their order by id.
 */
export function uuidv7(at: Date = new Date()): string {
  const ms = Math.max(0, at.getTime())
  const random = ms === lastMs ? lastRandom + 1n : freshRandom()
  lastMs = ms
  lastRandom = random
  const b = new Uint8Array(16)
  let t = ms
  for (let i = 5; i >= 0; i--) {
    b[i] = t % 256
    t = Math.floor(t / 256)
  }
  const a = Number(random >> B_BITS)
  b[6] = 0x70 | (a >> 8)
  b[7] = a & 0xff
  let rest = random & B_MASK
  for (let i = 15; i >= 8; i--) {
    b[i] = Number(rest & 0xffn)
    rest >>= 8n
  }
  b[8] = 0x80 | ((b[8] ?? 0) & 0x3f)
  const hex = [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
