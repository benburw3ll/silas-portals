// A start whose key doesn't open the home's secrets fails before it records that key's id
// (ADR-0021): "cli recovery-key check" and "import" still see the key the data is under.
import { randomBytes } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { keyIdOf } from '../src/backup/format.ts'
import { readKeyId } from '../src/backup/settings.ts'
import { startCore } from '../src/core.ts'
import { openDatabase } from '../src/db/client.ts'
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
