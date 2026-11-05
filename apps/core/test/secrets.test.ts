import { randomBytes } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { AsyncEntry } from '@napi-rs/keyring'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDatabase, type Db } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import { createLogger, flushLogger } from '../src/log.ts'
import { open, seal, SecretTamperedError } from '../src/secrets/crypto.ts'
import {
  importLegacyRingToken,
  importLegacySecrets,
  importLegacyWhoopTokens,
} from '../src/secrets/import-legacy.ts'
import {
  fileProvider,
  KEYRING_SERVICE,
  keyringProvider,
  MasterKeyError,
} from '../src/secrets/key-provider.ts'
import { Scrubber } from '../src/secrets/scrubber.ts'
import { SecretNameError, SecretStore } from '../src/secrets/store.ts'
import { tempHome } from './helpers.ts'

// Synthetic values only; assembled at runtime so no secret-shaped literal sits in the repo.
const fakeKey = () => 'sk-' + 'ant-' + randomBytes(24).toString('hex')

let dir: string
let cleanup: () => Promise<void>
let db: Db
let key: Buffer
let scrubber: Scrubber
let store: SecretStore
beforeEach(async () => {
  ;({ home: dir, cleanup } = await tempHome())
  db = openDatabase(join(dir, 'test.db'))
  await migrate(db.sqlite, [CORE_MIGRATIONS])
  key = randomBytes(32)
  scrubber = new Scrubber()
  store = await SecretStore.open(db, key, scrubber)
})
afterEach(async () => {
  db.close()
  await cleanup()
})

describe('seal / open', () => {
  it('round-trips and binds the name', () => {
    const sealed = seal(key, 'a.b', 'hello')
    expect(open(key, 'a.b', sealed)).toBe('hello')
    expect(() => open(key, 'a.c', sealed)).toThrow(SecretTamperedError)
    expect(() => open(randomBytes(32), 'a.b', sealed)).toThrow(SecretTamperedError)
  })

  it('detects a flipped bit', () => {
    const sealed = seal(key, 'a.b', 'hello')
    sealed.ciphertext[0] = (sealed.ciphertext[0] ?? 0) ^ 1
    expect(() => open(key, 'a.b', sealed)).toThrow(SecretTamperedError)
  })
})

describe('SecretStore', () => {
  it('round-trips a 10 KB secret and never stores it in plain text', async () => {
    const big = randomBytes(5 * 1024).toString('hex')
    await store.set('whoop.tokens', big)
    expect(await store.get('whoop.tokens')).toBe(big)
    db.sqlite.exec('PRAGMA wal_checkpoint(FULL)')
    expect((await readFile(join(dir, 'test.db'))).includes(Buffer.from(big.slice(0, 64)))).toBe(
      false,
    )
  })

  it('reports names and times, never values', async () => {
    const value = fakeKey()
    await store.set('anthropic.api-key', value)
    await store.set('telegram.bot-token', 'x'.repeat(20))
    expect(await store.has('anthropic.api-key')).toBe(true)
    expect(await store.get('missing.one')).toBeNull()
    const listed = await store.list()
    expect(listed.map((s) => s.name)).toEqual(['anthropic.api-key', 'telegram.bot-token'])
    expect(JSON.stringify(listed)).not.toContain(value)
  })

  it('overwrites and deletes', async () => {
    await store.set('hue.bridge', 'one')
    await store.set('hue.bridge', 'two')
    expect(await store.get('hue.bridge')).toBe('two')
    expect(await store.delete('hue.bridge')).toBe(true)
    expect(await store.delete('hue.bridge')).toBe(false)
    expect(await store.has('hue.bridge')).toBe(false)
  })

  it('refuses bad names', async () => {
    for (const bad of ['', 'Upper.case', 'has space', '../escape', 'trailing.']) {
      await expect(store.set(bad, 'v')).rejects.toThrow(SecretNameError)
    }
  })

  it('raises on a tampered row or a different master key', async () => {
    await store.set('ring.refresh-token', 'value-123456')
    db.sqlite.exec('UPDATE secrets SET ciphertext = randomblob(length(ciphertext))')
    await expect(store.get('ring.refresh-token')).rejects.toThrow(SecretTamperedError)

    await store.set('ring.refresh-token', 'value-123456')
    const other = await SecretStore.open(db, key, new Scrubber())
    expect(await other.get('ring.refresh-token')).toBe('value-123456')
    await expect(SecretStore.open(db, randomBytes(32), new Scrubber())).rejects.toThrow(
      SecretTamperedError,
    )
  })

  it('serializes rotations of the same secret', async () => {
    await store.set('whoop.tokens', '0')
    const seen: (string | null)[] = []
    const bump = async (current: string | null) => {
      seen.push(current)
      await new Promise((r) => setTimeout(r, 5))
      return String(Number(current) + 1)
    }
    const results = await Promise.all([
      store.rotate('whoop.tokens', bump),
      store.rotate('whoop.tokens', bump),
      store.rotate('whoop.tokens', bump),
    ])
    expect(seen).toEqual(['0', '1', '2'])
    expect(results).toEqual(['1', '2', '3'])
    expect(await store.get('whoop.tokens')).toBe('3')
  })

  it('keeps going after a failed rotation', async () => {
    await expect(
      store.rotate('whoop.tokens', () => Promise.reject(new Error('network down'))),
    ).rejects.toThrow('network down')
    expect(await store.rotate('whoop.tokens', () => Promise.resolve('fresh'))).toBe('fresh')
  })
})

describe('log scrubbing', () => {
  it('keeps secret values out of the log file, wherever they appear', async () => {
    const value = fakeKey()
    const hue = JSON.stringify({ bridge: '192.0.2.10', username: 'u'.repeat(40) })
    await store.set('anthropic.api-key', value)
    await store.set('hue.bridge', hue)

    const file = join(dir, 'core.log')
    const log = createLogger({ level: 'info', file, stdout: false, scrubber })
    log.info(`calling with ${value}`)
    log.info({ detail: { header: `Bearer ${value}` }, user: 'u'.repeat(40) }, 'nested')
    log.error({ err: new Error(`bad key ${value}`) }, 'failed')
    log.info({ token: 'anything' }, 'field redaction still applies')
    await flushLogger(log)

    const text = await readFile(file, 'utf8')
    expect(text).not.toContain(value)
    expect(text).not.toContain('u'.repeat(40))
    expect(text).not.toContain('anything')
    expect(text.match(/\[secret\]/g)?.length).toBeGreaterThanOrEqual(4)
  })

  it('also registers secrets that existed before the store opened', async () => {
    const value = fakeKey()
    await store.set('anthropic.api-key', value)
    const fresh = new Scrubber()
    await SecretStore.open(db, key, fresh)
    expect(fresh.scrubText(`x ${value} y`)).toBe('x [secret] y')
  })
})

describe('key providers', () => {
  it('file provider creates the key once and reuses it', async () => {
    const provider = fileProvider(join(dir, 'dev-master.key'))
    const first = await provider.loadOrCreateKey()
    expect(first).toHaveLength(32)
    expect(await fileProvider(join(dir, 'dev-master.key')).loadOrCreateKey()).toEqual(first)
  })

  it('file provider rejects a damaged key file', async () => {
    await writeFile(join(dir, 'bad.key'), 'not-a-key')
    await expect(fileProvider(join(dir, 'bad.key')).loadOrCreateKey()).rejects.toThrow(
      MasterKeyError,
    )
  })

  it.runIf(process.platform === 'win32')(
    'keyring provider stores one key per data home in Credential Manager',
    async () => {
      const a = keyringProvider(join(dir, 'home-a'))
      const b = keyringProvider(join(dir, 'home-b'))
      try {
        const keyA = await a.loadOrCreateKey()
        expect(await keyringProvider(join(dir, 'home-a')).loadOrCreateKey()).toEqual(keyA)
        expect(await b.loadOrCreateKey()).not.toEqual(keyA)
      } finally {
        // Remove the test entries again.
        const { createHash } = await import('node:crypto')
        for (const home of ['home-a', 'home-b']) {
          const account = `master-key-${createHash('sha256').update(join(dir, home).toLowerCase()).digest('hex').slice(0, 16)}`
          await new AsyncEntry(KEYRING_SERVICE, account).deletePassword()
        }
      }
    },
  )
})

/** v0.1's whoop-tokens.json, synthetic. */
const whoopTokens = () =>
  JSON.stringify({
    access_token: 'a'.repeat(30),
    refresh_token: 'b'.repeat(30),
    expires_at: '2026-03-10T16:00:00.0000000Z',
    scope: 'offline',
    saved_at: '2026-03-10T09:00:00.0000000-06:00',
  })

describe('importLegacySecrets', () => {
  it('copies static secrets once, the live bot token only when asked, and never rotating tokens', async () => {
    const legacy = join(dir, 'legacy')
    await mkdir(join(legacy, 'secrets'), { recursive: true })
    const apiKey = fakeKey()
    const bom = String.fromCharCode(0xfeff) // v0.1's PowerShell wrote some files with one
    await writeFile(join(legacy, 'secrets', 'anthropic.key'), `${bom}${apiKey}\r\n`)
    await writeFile(
      join(legacy, 'secrets', 'telegram.json'),
      JSON.stringify({ token: 'tg-' + 'x'.repeat(30) }),
    )
    await writeFile(
      join(legacy, 'secrets', 'telegram-dev.json'),
      JSON.stringify({ token: 'dev-' + 'y'.repeat(30) }),
    )
    await writeFile(join(legacy, 'secrets', 'hue.json'), '{ "bridge": "192.0.2.10" }')
    await writeFile(
      join(legacy, 'secrets', 'ring-token.json'),
      JSON.stringify({ refreshToken: 'r'.repeat(30) }),
    )
    await writeFile(
      join(legacy, 'secrets', 'whoop-config.json'),
      JSON.stringify({
        redirect_uri: 'http://localhost:8765/callback',
        client_id: 'client-1',
        client_secret: 's'.repeat(30),
      }),
    )
    await writeFile(join(legacy, 'secrets', 'whoop-tokens.json'), whoopTokens())

    const first = await importLegacySecrets(store, legacy)
    expect(Object.fromEntries(first.map((r) => [r.name, r.status]))).toEqual({
      'anthropic.api-key': 'imported',
      'anthropic.dev-api-key': 'missing',
      'telegram.bot-token': 'skipped',
      'telegram.dev-bot-token': 'imported',
      'hue.bridge': 'invalid',
      'whoop.client': 'imported',
    })
    // The client without v0.1's redirect URI; the rotating tokens stay with v0.1.
    expect(JSON.parse((await store.get('whoop.client')) ?? '')).toEqual({
      client_id: 'client-1',
      client_secret: 's'.repeat(30),
    })
    expect(await store.has('whoop.tokens')).toBe(false)
    expect(await store.has('ring.token')).toBe(false)
    expect(await store.has('telegram.bot-token')).toBe(false)
    expect(await store.get('anthropic.api-key')).toBe(apiKey)
    expect(JSON.stringify(first)).not.toContain(apiKey)
    expect((await store.list()).map((s) => s.name)).not.toContain('ring.refresh-token')

    const second = await importLegacySecrets(store, legacy, { withTelegram: true })
    expect(second.find((r) => r.name === 'anthropic.api-key')?.status).toBe('exists')
    expect(second.find((r) => r.name === 'telegram.bot-token')?.status).toBe('imported')
  })
})

describe('importLegacyWhoopTokens (WHOOP cutover)', () => {
  let legacy: string
  beforeEach(async () => {
    legacy = join(dir, 'legacy')
    await mkdir(join(legacy, 'secrets'), { recursive: true })
    await mkdir(join(legacy, 'data'), { recursive: true })
    await writeFile(join(legacy, 'secrets', 'whoop-tokens.json'), whoopTokens())
  })
  const stopWhoop = (stopped: boolean) =>
    writeFile(
      join(legacy, 'data', 'hub-state.json'),
      JSON.stringify({
        hidden: {},
        stopped: stopped ? { weight: true, whoop: true } : { weight: true },
      }),
    )

  it('refuses while v0.1’s WHOOP widget isn’t stopped, and touches nothing', async () => {
    expect((await importLegacyWhoopTokens(store, legacy)).status).toBe('running')
    await stopWhoop(false)
    expect((await importLegacyWhoopTokens(store, legacy)).status).toBe('running')
    expect(await store.has('whoop.tokens')).toBe(false)
    expect(await readFile(join(legacy, 'secrets', 'whoop-tokens.json'), 'utf8')).toBe(whoopTokens())
  })

  it('moves the tokens into core and renames v0.1’s file .migrated', async () => {
    await stopWhoop(true)
    expect(await importLegacyWhoopTokens(store, legacy)).toEqual({
      name: 'whoop.tokens',
      file: 'whoop-tokens.json',
      status: 'imported',
    })
    expect(JSON.parse((await store.get('whoop.tokens')) ?? '')).toEqual(JSON.parse(whoopTokens()))
    await expect(readFile(join(legacy, 'secrets', 'whoop-tokens.json'))).rejects.toThrow()
    expect(await readFile(join(legacy, 'secrets', 'whoop-tokens.json.migrated'), 'utf8')).toBe(
      whoopTokens(),
    )
    // Done once: v0.1's file is gone now.
    expect((await importLegacyWhoopTokens(store, legacy)).status).toBe('missing')
  })

  it('keeps tokens core already holds, unless told to overwrite', async () => {
    await stopWhoop(true)
    await store.set('whoop.tokens', '{"access_token":"newer"}')
    expect((await importLegacyWhoopTokens(store, legacy)).status).toBe('exists')
    expect(await readFile(join(legacy, 'secrets', 'whoop-tokens.json'), 'utf8')).toBe(whoopTokens())
    expect((await importLegacyWhoopTokens(store, legacy, { overwrite: true })).status).toBe(
      'imported',
    )
  })

  it('refuses a token file without a refresh token', async () => {
    await stopWhoop(true)
    await writeFile(join(legacy, 'secrets', 'whoop-tokens.json'), '{"access_token":"x"}')
    expect((await importLegacyWhoopTokens(store, legacy)).status).toBe('invalid')
  })
})

/** A synthetic Ring refresh token, made at runtime. */
const ringRefresh = () => 'rt-' + randomBytes(24).toString('hex')
/** v0.1's ring-token.json as its token store writes it, with the BOM a PowerShell edit leaves. */
const ringFile = (refreshToken: string) =>
  `${String.fromCharCode(0xfeff)}${JSON.stringify({ refreshToken, updatedAt: '2026-03-10T15:00:00.000Z' })}`
const NOW = new Date('2026-11-04T20:00:00.000Z')

describe('importLegacyRingToken (Ring cutover)', () => {
  let legacy: string
  let token: string
  let file: string
  beforeEach(async () => {
    legacy = join(dir, 'legacy')
    await mkdir(join(legacy, 'secrets'), { recursive: true })
    await mkdir(join(legacy, 'data'), { recursive: true })
    token = ringRefresh()
    file = join(legacy, 'secrets', 'ring-token.json')
    await writeFile(file, ringFile(token))
  })
  const stop = (stopped: Record<string, boolean>) =>
    writeFile(join(legacy, 'data', 'hub-state.json'), JSON.stringify({ hidden: {}, stopped }))
  const run = (overwrite = false) =>
    importLegacyRingToken(store, legacy, { overwrite, now: () => NOW })

  it('refuses unless v0.1’s Ring widget and its server are both stopped, and touches nothing', async () => {
    expect((await run()).status).toBe('running')
    await stop({ ring: true })
    expect((await run()).status).toBe('running')
    await stop({ ringserver: true, whoop: true })
    expect((await run()).status).toBe('running')
    expect(await store.has('ring.token')).toBe(false)
    expect(await readFile(file, 'utf8')).toBe(ringFile(token))
  })

  it('moves the token into core with the time of the move, and renames v0.1’s file .migrated', async () => {
    await stop({ ring: true, ringserver: true })
    const report = await run()
    expect(report).toEqual({ name: 'ring.token', file: 'ring-token.json', status: 'imported' })
    expect(JSON.stringify(report)).not.toContain(token)
    expect(JSON.parse((await store.get('ring.token')) ?? '')).toEqual({
      refreshToken: token,
      updatedAt: NOW.toISOString(),
    })
    await expect(readFile(file)).rejects.toThrow()
    expect(await readFile(`${file}.migrated`, 'utf8')).toBe(ringFile(token))
    expect((await run()).status).toBe('missing')
  })
})
