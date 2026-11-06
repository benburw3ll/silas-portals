// Where a home's master keys live, for restore and `cli recovery-key import` (ADR-0021): the
// current one, and older ones kept under an entry named by their key id, so the snapshots they
// made still open. A keyring entry is never lost: before the current key changes, it is kept
// under its id and read back. In Credential Manager the current key is this home's account
// (key-provider.ts) and a kept one `master-key-id-<key id>`; with the dev key file, the current
// one is `dev-master.key` and a kept one `dev-master-<key id>.key` beside it. Never logged.
import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Config } from '../config.ts'
import { credentialManager, type Keyring } from '../ops/legacy-home.ts'
import { resolvePaths } from '../paths.ts'
import { decodeKey, KEYRING_SERVICE, keyringAccount } from '../secrets/key-provider.ts'
import { keyIdOf } from './format.ts'

export class KeyStoreError extends Error {
  override name = 'KeyStoreError'
}

export interface KeyStore {
  /** This home's master key, or null when it has none. */
  current: () => Promise<Buffer | null>
  /** A key kept under its id, or the current one when it has that id. */
  byId: (keyId: string) => Promise<Buffer | null>
  /** Keeps `key` under its id, and proves it reads back. */
  keep: (key: Buffer) => Promise<void>
  /**
   * Makes `key` this home's master key: the current one, if another, is kept under its id first,
   * and `key` too, so an interrupted change can be finished. Each step is read back.
   */
  makeCurrent: (key: Buffer) => Promise<void>
}

interface Slots {
  get: (slot: string | null) => Promise<string | null>
  set: (slot: string | null, value: string) => Promise<void>
}

function storeOf(slots: Slots, where: string): KeyStore {
  const read = async (slot: string | null) => {
    const value = await slots.get(slot)
    return value === null ? null : decodeKey(value, where)
  }
  const write = async (slot: string | null, key: Buffer) => {
    const value = key.toString('base64')
    await slots.set(slot, value)
    if ((await slots.get(slot))?.trim() !== value) {
      throw new KeyStoreError(`A key written to ${where} didn't read back the same.`)
    }
  }
  const keep = async (key: Buffer) => {
    const id = keyIdOf(key)
    const there = await read(id)
    if (there?.equals(key) === true) return
    if (there !== null) throw new KeyStoreError(`${where} holds another key under the id ${id}.`)
    await write(id, key)
  }
  return {
    current: () => read(null),
    byId: async (keyId) => {
      const now = await read(null)
      if (now !== null && keyIdOf(now) === keyId) return now
      return read(keyId)
    },
    keep,
    makeCurrent: async (key) => {
      const now = await read(null)
      if (now?.equals(key) === true) return
      if (now !== null) await keep(now)
      await keep(key)
      await write(null, key)
    },
  }
}

/** Credential Manager, for a real home; tests pass a stand-in keyring. */
export function keyringStore(home: string, keyring: Keyring = credentialManager): KeyStore {
  const account = (slot: string | null) =>
    slot === null ? keyringAccount(home) : `master-key-id-${slot}`
  return storeOf(
    {
      get: (slot) => keyring.get(KEYRING_SERVICE, account(slot)),
      set: (slot, value) => keyring.set(KEYRING_SERVICE, account(slot), value),
    },
    'Credential Manager',
  )
}

/** The dev key file and its kept keys beside it: dev and test homes only. */
export function fileStore(home: string): KeyStore {
  const file = (slot: string | null) =>
    slot === null ? resolvePaths(home).devMasterKey : join(home, `dev-master-${slot}.key`)
  return storeOf(
    {
      get: async (slot) => {
        try {
          return (await readFile(file(slot), 'utf8')).trim()
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
          throw err
        }
      },
      set: async (slot, value) => {
        const tmp = `${file(slot)}.${randomUUID().slice(0, 8)}.tmp`
        try {
          await writeFile(tmp, value + '\n', { mode: 0o600, flag: 'wx' })
          await rename(tmp, file(slot))
        } finally {
          await rm(tmp, { force: true })
        }
      },
    },
    'the dev key file',
  )
}

/** The store a home's config names. */
export const keyStoreFor = (config: Pick<Config, 'home' | 'keyProvider'>): KeyStore =>
  config.keyProvider === 'file' ? fileStore(config.home) : keyringStore(config.home)
