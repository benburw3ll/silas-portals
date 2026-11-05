// The rename from WidgetButler (ADR-0018): an old home is adopted with its data and its key.
import { randomBytes } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startCore, type RunningCore } from '../src/core.ts'
import { openDatabase } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import {
  adoptLegacyHome,
  adoptLegacyHomeForCli,
  LegacyHomeError,
  type Keyring,
} from '../src/ops/legacy-home.ts'
import { keyringAccount } from '../src/secrets/key-provider.ts'
import { Scrubber } from '../src/secrets/scrubber.ts'
import { SecretStore } from '../src/secrets/store.ts'
import { tempHome, testConfig } from './helpers.ts'

// The old names, which only this test and ops/legacy-home.ts may still use.
const OLD_NAME = 'WidgetButler'
const OLD_DB = 'widgetbutler.db'

const cleanups: (() => Promise<void>)[] = []
let core: RunningCore | undefined
afterEach(async () => {
  await core?.stop('test done')
  core = undefined
  for (const c of cleanups.splice(0)) await c()
})

async function newDir(): Promise<string> {
  const { home, cleanup } = await tempHome()
  cleanups.push(cleanup)
  return home
}

/**
 * An old-style database in `home` holding one secret, with everything still in its WAL: the
 * main file alone has none of it, so the secret only reads back if both files moved together.
 */
async function oldDatabase(home: string, key: Buffer): Promise<void> {
  const scratch = mkdtempSync(join(tmpdir(), 'wb-legacy-'))
  cleanups.push(() => rm(scratch, { recursive: true, force: true }))
  const db = openDatabase(join(scratch, 'x.db'))
  db.sqlite.exec('PRAGMA wal_autocheckpoint = 0')
  await migrate(db.sqlite, [CORE_MIGRATIONS])
  const store = await SecretStore.open(db, key, new Scrubber())
  await store.set('example.token', 'synthetic-value')
  mkdirSync(home, { recursive: true })
  copyFileSync(join(scratch, 'x.db'), join(home, OLD_DB))
  copyFileSync(join(scratch, 'x.db-wal'), join(home, `${OLD_DB}-wal`))
  db.close()
}

/** Credential Manager in memory. */
function fakeKeyring(): Keyring & { entries: Map<string, string> } {
  const entries = new Map<string, string>()
  return {
    entries,
    get: (service, account) => Promise.resolve(entries.get(`${service}/${account}`) ?? null),
    set: (service, account, value) => {
      entries.set(`${service}/${account}`, value)
      return Promise.resolve()
    },
  }
}

describe('adopting a home from before the rename', () => {
  it('renames the database with its WAL and backups, and the secret still opens', async () => {
    const home = await newDir()
    const key = randomBytes(32)
    await oldDatabase(home, key)
    writeFileSync(join(home, 'dev-master.key'), key.toString('base64'))
    mkdirSync(join(home, 'backups'))
    writeFileSync(join(home, 'backups', 'widgetbutler-20261101T000000Z-daily.db'), '')

    core = await startCore(testConfig(home), { stdout: false, plugins: [] })
    expect(await core.secrets.get('example.token')).toBe('synthetic-value')
    expect(readdirSync(home).filter((f) => f.endsWith('.db'))).toEqual(['silas-portals.db'])
    expect(readdirSync(join(home, 'backups'))).toContain('silas-portals-20261101T000000Z-daily.db')
  })

  it('does nothing to a home that has nothing old in it', async () => {
    const home = await newDir()
    expect(adoptLegacyHome(home, null)).toEqual({
      folderMoved: false,
      databaseFiles: 0,
      backups: 0,
    })
    expect(readdirSync(home)).toEqual([])
  })

  it('moves the old default home and copies its key, leaving the old entry in place', async () => {
    const localAppData = await newDir()
    const oldHome = join(localAppData, OLD_NAME)
    const home = join(localAppData, 'SilasPortals')
    const key = randomBytes(32)
    await oldDatabase(oldHome, key)
    const keyring = fakeKeyring()
    const oldEntry = `${OLD_NAME}/${keyringAccount(oldHome)}`
    keyring.entries.set(oldEntry, key.toString('base64'))

    const lines = await adoptLegacyHomeForCli(
      { home, localAppData, keyProvider: 'keyring' },
      keyring,
    )
    expect(lines.map((l) => l.msg)).toEqual([
      'rename migration: data home folder moved',
      'rename migration: database renamed',
      'rename migration: master key copied and proven',
    ])
    expect(existsSync(oldHome)).toBe(false)
    expect(keyring.entries.get(`SilasPortals/${keyringAccount(home)}`)).toBe(key.toString('base64'))
    expect(keyring.entries.get(oldEntry)).toBe(key.toString('base64'))
    // Done once: a second run finds the new entry and does nothing.
    expect(
      await adoptLegacyHomeForCli({ home, localAppData, keyProvider: 'keyring' }, keyring),
    ).toEqual([])
  })

  it('refuses to go on when no stored key opens the secrets', async () => {
    const localAppData = await newDir()
    const home = join(localAppData, 'SilasPortals')
    await oldDatabase(home, randomBytes(32))
    const keyring = fakeKeyring()
    keyring.entries.set(
      `${OLD_NAME}/${keyringAccount(join(localAppData, OLD_NAME))}`,
      randomBytes(32).toString('base64'),
    )

    await expect(
      adoptLegacyHomeForCli({ home, localAppData, keyProvider: 'keyring' }, keyring),
    ).rejects.toThrow(LegacyHomeError)
    expect(keyring.entries.has(`SilasPortals/${keyringAccount(home)}`)).toBe(false)
  })
})
