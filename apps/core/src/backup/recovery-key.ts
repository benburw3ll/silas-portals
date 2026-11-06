// The recovery key (ADR-0021): the home's master key in a form a person can keep. A version
// prefix, then the key and a 3-byte checksum in Crockford base32 (digits and letters, without
// I, L, O and U), in groups of four: SP1-XXXX-XXXX-...-XXXX, 14 groups. The checksum catches a
// typo before anything is tried. Reading forgives case, spaces and the letters people mix up.
import { createHash } from 'node:crypto'
import { KEY_BYTES } from '../secrets/key-provider.ts'

const PREFIX = 'SP1'
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const CHECK_BYTES = 3
const CHARS = Math.ceil(((KEY_BYTES + CHECK_BYTES) * 8) / 5)

export class RecoveryKeyError extends Error {
  override name = 'RecoveryKeyError'
}

const checksum = (key: Buffer): Buffer =>
  createHash('sha256').update(PREFIX).update(key).digest().subarray(0, CHECK_BYTES)

/** The master key as a recovery key. Only `cli recovery-key export` shows it, on a terminal. */
export function encodeRecoveryKey(key: Buffer): string {
  if (key.length !== KEY_BYTES) throw new RecoveryKeyError('not a master key')
  const bytes = Buffer.concat([key, checksum(key)])
  let bits = 0
  let value = 0
  let out = ''
  for (const byte of bytes) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += ALPHABET.charAt((value >>> (bits - 5)) & 31)
      bits -= 5
    }
  }
  if (bits > 0) out += ALPHABET.charAt((value << (5 - bits)) & 31)
  return [PREFIX, ...(out.match(/.{1,4}/g) ?? [])].join('-')
}

/** A recovery key as typed or pasted, back to the master key; RecoveryKeyError on any typo. */
export function decodeRecoveryKey(text: string): Buffer {
  const clean = text.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1')
  if (!clean.startsWith(PREFIX)) {
    throw new RecoveryKeyError(`That isn't a recovery key: one starts with ${PREFIX}-.`)
  }
  const body = clean.slice(PREFIX.length)
  if (body.length !== CHARS || !/^[0-9A-HJKMNP-TV-Z]+$/.test(body)) {
    throw new RecoveryKeyError(
      "That recovery key has the wrong length or a character it can't have: check it again.",
    )
  }
  const bytes: number[] = []
  let bits = 0
  let value = 0
  for (const c of body) {
    value = ((value << 5) | ALPHABET.indexOf(c)) & 0xffff
    bits += 5
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  const all = Buffer.from(bytes.slice(0, KEY_BYTES + CHECK_BYTES))
  const key = all.subarray(0, KEY_BYTES)
  if (!checksum(key).equals(all.subarray(KEY_BYTES))) {
    throw new RecoveryKeyError('That recovery key has a typo: its checksum is wrong.')
  }
  return Buffer.from(key)
}
