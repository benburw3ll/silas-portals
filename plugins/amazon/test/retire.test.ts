// The retired mail source (ADR-0051): a home that had it keeps its order lines and basket, loses
// the two tables at the migration and the two secrets at the portal's first state check.
// Synthetic rows and values only.
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { afterEach, describe, expect, it } from 'vitest'
import { amazonPlugin } from '../server/index.ts'
import { basket, lines } from '../server/schema.ts'

const NOW = new Date('2026-02-01T12:00:00.000Z')
const T = '2026-01-01T15:00:00.000Z'

/** SQLite's own list of tables, to see which are left. */
const master = sqliteTable('sqlite_master', { type: text('type'), name: text('name') })

/** A home as the mail source left it: lines, a basket line and both of its tables with rows. */
const SEED = [
  `INSERT INTO amazon_lines VALUES ('111-0000001-0000001', 'B0EXAMPLE1', 'Example Oat Drink 1 L', 2, 199, 'USD', 'Closed', 'Amazon.com', '${T}', '2026-01-01', '${T}', '${T}');`,
  `INSERT INTO amazon_basket VALUES ('B0EXAMPLE1', 'Example Oat Drink 1 L', 3, 'oat drink', '${T}', '${T}');`,
  `INSERT INTO amazon_mail_seen VALUES ('m-example-1', '${T}', 1, '${T}');`,
  `INSERT INTO amazon_mail_check VALUES (1, '${T}', 1, NULL, 0);`,
].join('\n')

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

/** The real migrations with the seed run after the mail tables were made, before they go. */
function seededMigrations(): URL {
  const from = fileURLToPath(new URL('../migrations/', import.meta.url))
  const dir = mkdtempSync(join(tmpdir(), 'amazon-retire-'))
  dirs.push(dir)
  cpSync(from, dir, { recursive: true })
  mkdirSync(join(dir, '20261121000000_seed'))
  writeFileSync(join(dir, '20261121000000_seed', 'migration.sql'), SEED)
  return pathToFileURL(`${dir}/`)
}

describe('the retired mail source', () => {
  it('drops its tables and secrets once, and keeps the lines and the basket', async () => {
    const plugin = amazonPlugin()
    const secrets = new Map([
      ['gmail-client', 'example-client'],
      ['gmail-tokens', 'example-value'],
    ])
    const logs: { fields: unknown; msg: string }[] = []
    const keep = (fields: unknown, msg: string) => {
      logs.push({ fields, msg })
    }
    const log = { debug: keep, info: keep, warn: keep, error: keep }
    const { ctx } = fakeContext({ now: NOW, db: testDb(seededMigrations()), secrets, log })

    const tables = (await ctx.db.select({ name: master.name }).from(master)).map((t) => t.name)
    expect(tables).toContain('amazon_lines')
    expect(tables).not.toContain('amazon_mail_seen')
    expect(tables).not.toContain('amazon_mail_check')

    expect(await plugin.status?.(ctx)).toEqual({ state: 'ready' })
    expect([...secrets.keys()]).toEqual([])
    // The later migrations run on its lines: a column added since (#1131's) comes in empty.
    expect(
      await ctx.db
        .select({ asin: lines.asin, quantity: lines.quantity, almBrand: lines.almBrand })
        .from(lines),
    ).toEqual([{ asin: 'B0EXAMPLE1', quantity: 2, almBrand: null }])
    expect(await ctx.db.select({ quantity: basket.quantity }).from(basket)).toEqual([
      { quantity: 3 },
    ])

    // The next start of core does nothing, and the log names the secrets, never their values.
    await plugin.status?.(ctx)
    await amazonPlugin().status?.(ctx)
    const said = JSON.stringify(logs)
    expect(said).toContain('amazon.gmail-tokens')
    expect(said).not.toContain('example-value')
    expect(logs.filter((l) => l.msg === 'retired secrets deleted')).toHaveLength(1)
  })
})
