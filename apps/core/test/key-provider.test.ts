// keyProviderFor (DC-20): the one choice of a home's key provider gives, for every config, the
// provider the seven copies it replaced gave: the same kind, the same key file or Credential
// Manager entry, the same key and the same errors. The keyring is a fake here: nothing reaches
// Credential Manager, and no key is printed.
import { randomBytes } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Config } from '../src/config.ts'
import { resolvePaths } from '../src/paths.ts'
import { fileProvider, keyProviderFor, keyringProvider } from '../src/secrets/key-provider.ts'
import { tempHome } from './helpers.ts'

/** Every keyring entry made, by service and account; none holds a key. */
const entries = vi.hoisted(() => [] as string[])
vi.mock('@napi-rs/keyring', () => ({
  AsyncEntry: class {
    constructor(service: string, account: string) {
      entries.push(`${service}/${account}`)
    }
    getPassword() {
      return Promise.resolve(null)
    }
    setPassword() {
      return Promise.reject(new Error('the fake keyring stores nothing'))
    }
  },
}))

type KeyConfig = Pick<Config, 'home' | 'keyProvider'>

/** The choice as each of the seven places wrote it before. */
const before = (config: KeyConfig) =>
  config.keyProvider === 'file'
    ? fileProvider(resolvePaths(config.home).devMasterKey)
    : keyringProvider(config.home)

let home: string
let cleanup: () => Promise<void>
beforeEach(async () => {
  ;({ home, cleanup } = await tempHome())
})
afterEach(async () => {
  await cleanup()
})

/** What a provider gives back: whether it is the key (never its bytes), or its error. */
const outcome = async (load: () => Promise<Buffer | null>, key: Buffer) => {
  try {
    const got = await load()
    return got === null ? 'none' : got.equals(key) ? 'the key' : 'another key'
  } catch (err) {
    return `error: ${err instanceof Error ? `${err.name}: ${err.message}` : String(err)}`
  }
}

it('gives the provider each place chose before, for every config', async () => {
  const key = randomBytes(32)
  const withKey: KeyConfig = { home: join(home, 'with-key'), keyProvider: 'file' }
  const noKey: KeyConfig = { home: join(home, 'no-key'), keyProvider: 'file' }
  const badKey: KeyConfig = { home: join(home, 'bad-key'), keyProvider: 'file' }
  // Credential Manager: one entry per home, whatever the case of its path.
  const upper: KeyConfig = { home: join(home, 'Real-Home'), keyProvider: 'keyring' }
  const lower: KeyConfig = { home: join(home, 'real-home'), keyProvider: 'keyring' }
  for (const [config, file] of [
    [withKey, key.toString('base64')],
    [badKey, 'not a key'],
  ] as const) {
    await mkdir(config.home, { recursive: true })
    await writeFile(resolvePaths(config.home).devMasterKey, file)
  }

  for (const config of [withKey, noKey, badKey, upper, lower]) {
    entries.length = 0
    const was = before(config)
    const wasEntries = [...entries]
    entries.length = 0
    const now = keyProviderFor(config)
    expect(now.kind, config.home).toBe(was.kind)
    expect(entries, config.home).toEqual(wasEntries)
    expect(await outcome(now.loadKey, key), config.home).toBe(await outcome(was.loadKey, key))
  }

  // And what each gave: the home's key file, nothing, the file's error, the same one entry.
  expect(await outcome(keyProviderFor(withKey).loadKey, key)).toBe('the key')
  expect(await outcome(keyProviderFor(noKey).loadKey, key)).toBe('none')
  expect(await outcome(keyProviderFor(badKey).loadKey, key)).toMatch(/^error: MasterKeyError/)
  entries.length = 0
  expect(keyProviderFor(upper).kind).toBe('keyring')
  keyProviderFor(lower)
  expect(entries).toHaveLength(2)
  expect(entries[0]).toBe(entries[1])
})
