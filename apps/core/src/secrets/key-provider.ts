// Where the 256-bit master key lives (ADR-0004). Only the key goes in Credential Manager; the
// secrets themselves are encrypted in SQLite, because rotating tokens outgrow its 2560-byte limit.
import { createHash, randomBytes } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { AsyncEntry } from '@napi-rs/keyring'
import type { Config } from '../config.ts'
import { resolvePaths } from '../paths.ts'

export const KEY_BYTES = 32
/** Before ADR-0018 it was the old product name; ops/legacy-home.ts copies the key over once. */
export const KEYRING_SERVICE = 'SilasPortals'

export interface KeyProvider {
  readonly kind: 'keyring' | 'file'
  /** The master key, created on first use. */
  loadOrCreateKey: () => Promise<Buffer>
  /** The master key, or null if there is none yet. Never creates one. */
  loadKey: () => Promise<Buffer | null>
}

export class MasterKeyError extends Error {
  override name = 'MasterKeyError'
}

export function decodeKey(encoded: string, where: string): Buffer {
  const key = Buffer.from(encoded.trim(), 'base64')
  if (key.length !== KEY_BYTES) {
    throw new MasterKeyError(`The master key in ${where} is not ${String(KEY_BYTES)} bytes.`)
  }
  return key
}

/**
 * The Credential Manager account for a data home. It is derived from the home's path, so a dev
 * or test home never shares the real home's key.
 */
export const keyringAccount = (home: string): string =>
  `master-key-${createHash('sha256').update(home.toLowerCase()).digest('hex').slice(0, 16)}`

/** Windows Credential Manager (or the platform keyring), one account per data home. */
export function keyringProvider(home: string): KeyProvider {
  const account = keyringAccount(home)
  const entry = new AsyncEntry(KEYRING_SERVICE, account)
  const loadKey = async () => {
    const stored = await entry.getPassword()
    return stored === null ? null : decodeKey(stored, `Credential Manager (${account})`)
  }
  return {
    kind: 'keyring',
    loadKey,
    loadOrCreateKey: async () => {
      const stored = await loadKey()
      if (stored !== null) return stored
      const key = randomBytes(KEY_BYTES)
      await entry.setPassword(key.toString('base64'))
      return key
    },
  }
}

/** A key file in the data home. For dev and tests only, never for real data. */
export function fileProvider(file: string): KeyProvider {
  const loadKey = async () => {
    let text: string
    try {
      text = await readFile(file, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw err
    }
    return decodeKey(text, file)
  }
  return {
    kind: 'file',
    loadKey,
    loadOrCreateKey: async () => {
      const stored = await loadKey()
      if (stored !== null) return stored
      const key = randomBytes(KEY_BYTES)
      await writeFile(file, key.toString('base64') + '\n', { mode: 0o600, flag: 'wx' })
      return key
    },
  }
}

/**
 * The home's key provider, as its config names it: the dev key file in the data home for
 * SILAS_KEY_PROVIDER=file (dev and tests), Credential Manager otherwise. Making one reads nothing.
 */
export const keyProviderFor = (config: Pick<Config, 'home' | 'keyProvider'>): KeyProvider =>
  config.keyProvider === 'file'
    ? fileProvider(resolvePaths(config.home).devMasterKey)
    : keyringProvider(config.home)
