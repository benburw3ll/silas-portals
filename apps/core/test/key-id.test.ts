// A start whose key doesn't open the home's secrets fails before it records that key's id
// (ADR-0021): "cli recovery-key check" and "import" still see the key the data is under. A home
// with no secrets keeps the id it recorded until a passed check proves the owner holds another,
// and each snapshot carries the id of its sealing key.
import { randomBytes } from 'node:crypto'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it } from 'vitest'
import { checkCopy } from '../src/backup/db-check.ts'
import { keyIdOf } from '../src/backup/format.ts'
import { encodeRecoveryKey } from '../src/backup/recovery-key.ts'
import { readKeyId } from '../src/backup/settings.ts'
import { startCore } from '../src/core.ts'
import { openDatabase } from '../src/db/client.ts'
import { checkRecoveryKey, importRecoveryKey } from '../src/ops/recovery-key.ts'
import { SecretTamperedError } from '../src/secrets/crypto.ts'
import { tempHome, testConfig } from './helpers.ts'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c()
})

it('keeps the id of the key the secrets are under when another key fails to open them', async () => {
  const { home, cleanup } = await tempHome()
  cleanups.push(cleanup)
  const core = await startCore(testConfig(home), { stdout: false, plugins: [] })
  await core.secrets.set('example.token', 'synthetic-value')
  await core.stop('test done')
  const keyFile = join(home, 'dev-master.key')
  const first = keyIdOf(Buffer.from((await readFile(keyFile, 'utf8')).trim(), 'base64'))

  // Another valid key in its place, as on a home copied from another machine.
  await writeFile(keyFile, randomBytes(32).toString('base64'))
  await expect(startCore(testConfig(home), { stdout: false, plugins: [] })).rejects.toThrow(
    SecretTamperedError,
  )

  const db = openDatabase(join(home, 'silas-portals.db'))
  try {
    expect(await readKeyId(db)).toBe(first)
  } finally {
    db.close()
  }
})

it('keeps the recorded id in a home with no secrets when a new key replaces a lost one', async () => {
  const { home, cleanup } = await tempHome()
  cleanups.push(cleanup)
  await (await startCore(testConfig(home), { stdout: false, plugins: [] })).stop('test done')
  const keyFile = join(home, 'dev-master.key')
  const first = keyIdOf(Buffer.from((await readFile(keyFile, 'utf8')).trim(), 'base64'))

  // The dev key deleted, as a lost Credential Manager entry would be: the next start makes a
  // new key, which opens the zero stored secrets, and must not take the recorded id's place.
  await rm(keyFile)
  await (await startCore(testConfig(home), { stdout: false, plugins: [] })).stop('test done')
  const second = keyIdOf(Buffer.from((await readFile(keyFile, 'utf8')).trim(), 'base64'))
  expect(second).not.toBe(first)

  const db = openDatabase(join(home, 'silas-portals.db'))
  try {
    expect(await readKeyId(db)).toBe(first)
  } finally {
    db.close()
  }
})

it("takes a checked key as the home's, so its import works after the keyring is lost again", async () => {
  const { home, cleanup } = await tempHome()
  cleanups.push(cleanup)
  const config = testConfig(home)
  const keyFile = join(home, 'dev-master.key')
  const restart = async () => (await startCore(config, { stdout: false, plugins: [] })).stop('done')
  const current = async () => Buffer.from((await readFile(keyFile, 'utf8')).trim(), 'base64')

  await restart()
  await rm(keyFile)
  await restart()
  // The new key, exported and checked: the owner holds it, and the snapshots are sealed under it.
  const checked = await current()
  expect((await checkRecoveryKey(config, encodeRecoveryKey(checked))).recorded).toBe(true)

  await rm(keyFile)
  await restart()
  const imported = await importRecoveryKey(config, encodeRecoveryKey(checked))
  expect(imported.keyId).toBe(keyIdOf(checked))
  expect(keyIdOf(await current())).toBe(keyIdOf(checked))
})

it("gives a snapshot's copy the id of the key that seals it, so its restore proves that key", async () => {
  const { home, cleanup } = await tempHome()
  cleanups.push(cleanup)
  const file = join(home, 'copy.db')
  const raw = new DatabaseSync(file)
  raw.exec(
    'CREATE TABLE settings (owner TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, ' +
      'updated_at TEXT NOT NULL, PRIMARY KEY (owner, key))',
  )
  raw
    .prepare("INSERT INTO settings VALUES ('core', 'key.id', ?, '2026-01-01T00:00:00.000Z')")
    .run(JSON.stringify('aaaaaaaaaaaaaaaa'))
  raw.close()

  await checkCopy(file, { prepare: true, keyId: 'bbbbbbbbbbbbbbbb' })
  const db = openDatabase(file)
  try {
    expect(await readKeyId(db)).toBe('bbbbbbbbbbbbbbbb')
  } finally {
    db.close()
  }
})
