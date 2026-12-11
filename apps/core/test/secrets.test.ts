import { randomBytes } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { AsyncEntry } from '@napi-rs/keyring'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openDatabase, type Db } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import { createLogger, flushLogger } from '../src/log.ts'
import { open, seal, SecretTamperedError } from '../src/secrets/crypto.ts'
import {
  fileProvider,
  KEYRING_SERVICE,
  keyringProvider,
  MasterKeyError,
} from '../src/secrets/key-provider.ts'
import { pluginSecrets } from '../src/plugins/secrets.ts'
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

  it('masks a longer value whole when a shorter one inside it was added first', () => {
    const id = randomBytes(6).toString('hex')
    const token = `${id}:${randomBytes(16).toString('hex')}`
    const fresh = new Scrubber()
    fresh.add(id)
    fresh.add(token)
    expect(fresh.scrubText(`bot${token}/send and ${id}`)).toBe('bot[secret]/send and [secret]')
  })

  it("masks a JSON secret's token, and a line written at the time beside it keeps its own time", async () => {
    // A token kept with the time it was stored, as a rotation writes it, and a line in that
    // same millisecond.
    const at = new Date('2026-01-01T00:00:00.000Z')
    const [token, device] = [randomBytes(16).toString('hex'), randomBytes(8).toString('hex')]
    vi.useFakeTimers({ toFake: ['Date'], now: at })
    try {
      const value = JSON.stringify({ refreshToken: token, device, updatedAt: at.toISOString() })
      await store.rotate('zorbulon.token', () => Promise.resolve(value))
      const file = join(dir, 'core.log')
      const log = createLogger({ level: 'info', file, stdout: false, scrubber })
      log.info(`stored the rotated token ${token} for ${device}`)
      await flushLogger(log)
      expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({
        time: at.toISOString(),
        msg: 'stored the rotated token [secret] for [secret]',
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('masks a bare secret that looks like a time, and a JSON string that only starts with one', () => {
    const time = '2026-01-01T00:00:00.000Z'
    const longer = `${time}/${randomBytes(8).toString('hex')}`
    const fresh = new Scrubber()
    fresh.add(time)
    expect(fresh.scrubText(`"time":"${time}"`)).toBe('"time":"[secret]"')
    const inside = new Scrubber()
    inside.add(JSON.stringify({ session: longer, updatedAt: time }))
    expect(inside.scrubText(`${longer} at ${time}`)).toBe(`[secret] at ${time}`)
  })

  it('also registers secrets that existed before the store opened', async () => {
    const value = fakeKey()
    await store.set('anthropic.api-key', value)
    const fresh = new Scrubber()
    await SecretStore.open(db, key, fresh)
    expect(fresh.scrubText(`x ${value} y`)).toBe('x [secret] y')
  })
})

describe('a replace write (condition 7)', () => {
  /** A changing commissioning state, as the Echo portal writes it: one base64 string. */
  const state = () => randomBytes(48).toString('base64')
  const masked = (...values: string[]) => scrubber.scrubText(values.join(' '))

  it('100 writes of a changing matter-state leave the scrubber where one left it; rotated values stay masked', async () => {
    const [first, second] = [fakeKey(), fakeKey()]
    await store.rotate('whoop.tokens', () => Promise.resolve(first))
    await store.rotate('whoop.tokens', () => Promise.resolve(second))
    const echo = pluginSecrets(store, 'echo')
    const states = Array.from({ length: 100 }, state)
    await echo.set('matter-state', states[0] ?? '', { replace: true })
    const once = scrubber.size
    for (const s of states.slice(1)) await echo.set('matter-state', s, { replace: true })
    expect(scrubber.size).toBe(once)
    expect(masked(states[99] ?? '', first, second)).toBe('[secret] [secret] [secret]')
    expect(masked(states[0] ?? '')).toBe(states[0])
  })

  it('a replace rotation forgets the value it replaced and masks the new one', async () => {
    const [first, second] = [state(), state()]
    const zorbulon = pluginSecrets(store, 'zorbulon')
    await zorbulon.rotate('session', () => Promise.resolve(first), { replace: true })
    await zorbulon.rotate('session', () => Promise.resolve(second), { replace: true })
    expect(masked(first, second)).toBe(`${first} [secret]`)
    expect(await zorbulon.get('session')).toBe(second)
  })

  it('masks the base64-wrapped state as one value, never a label inside it', async () => {
    const label = 'Zorbulon Lamp'
    const wrapped = Buffer.from(JSON.stringify({ node: { nodeLabel: label } })).toString('base64')
    await pluginSecrets(store, 'echo').set('matter-state', wrapped, { replace: true })
    expect(masked(`switch ${label}`, wrapped)).toBe(`switch ${label} [secret]`)
  })

  it("never unmasks a value another portal's secret or a token still has", async () => {
    const [shared, unnamed, sameShortName] = [state(), state(), state()]
    await pluginSecrets(store, 'zorbulon').set('matter-state', sameShortName)
    await store.set('zorbulon.other', shared)
    // Core's tokens register with no secret name (auth/tokens.ts).
    scrubber.add(unnamed)
    const echo = pluginSecrets(store, 'echo')
    for (const s of [shared, unnamed, state()]) await echo.set('matter-state', s, { replace: true })
    expect(masked(shared, unnamed, sameShortName)).toBe('[secret] [secret] [secret]')
  })

  it('keeps values masked while they wait behind a replace of the same name', async () => {
    const echo = pluginSecrets(store, 'echo')
    const [a, b, c] = [state(), state(), state()]
    const seen: string[] = []
    await Promise.all([
      echo.set('matter-state', a, { replace: true }).then(() => seen.push(masked(b, c))),
      echo.set('matter-state', b, { replace: true }),
      echo.set('matter-state', c),
    ])
    expect(seen).toEqual(['[secret] [secret]'])
    expect(masked(c)).toBe('[secret]')
    expect(await echo.get('matter-state')).toBe(c)
  })

  it('keeps the stored value masked when the write fails', async () => {
    const echo = pluginSecrets(store, 'echo')
    const [stored, next] = [state(), state()]
    await echo.set('matter-state', stored, { replace: true })
    db.sqlite.exec(
      "CREATE TRIGGER refuse BEFORE UPDATE ON secrets BEGIN SELECT RAISE(ABORT, 'refused'); END",
    )
    await expect(echo.set('matter-state', next, { replace: true })).rejects.toThrow()
    expect(masked(stored, next)).toBe('[secret] [secret]')
    expect(await echo.get('matter-state')).toBe(stored)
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
