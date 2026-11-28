// The linked migration (#1331) on a synthetic home from before it: a `sent` line meant only that
// its links were handed over, so each one no checkout act could have put in a cart becomes
// `linked`, and the next confirm takes it again. Invented products and times only.
import { testDb } from '@silas/sdk/testing/db'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { asc } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { basket, fills } from '../server/schema.ts'

/** Sorts after the last migration before the linked one, so it seeds the old meaning. */
const SEED = '20261127000000_seed'
const AT = '2026-04-01T10:00:00.000Z'

const line = (asin: string, sentAt: string) =>
  `INSERT INTO amazon_basket (asin, name, quantity, query, state, why, price_minor, currency, sent_at, created_at, updated_at) VALUES ('${asin}', 'Example product ${asin}', 1, NULL, 'sent', 'owner', 199, 'USD', '${sentAt}', '${AT}', '${AT}');`

describe('the linked migration (#1331)', () => {
  it('turns sent lines no later checkout could have filled into linked, and makes the fills table', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'amazon-linked-'))
    cpSync(fileURLToPath(new URL('../migrations/', import.meta.url)), dir, { recursive: true })
    mkdirSync(join(dir, SEED))
    writeFileSync(
      join(dir, SEED, 'migration.sql'),
      [
        // The only checkout act there was came a day before these four: only links went.
        `INSERT INTO amazon_checkouts (host, state, ran, units, created_at) VALUES ('www.amazon.com', 'stopped', 2, 1, '2026-03-31T10:00:00.000Z');`,
        line('B0EXAMPLE1', AT),
        line('B0EXAMPLE2', AT),
        line('B0EXAMPLE3', AT),
        line('B0EXAMPLE4', AT),
        // Sent at a confirm whose checkout act ran right after: it may be in the cart, so it stays.
        line('B0EXAMPLE5', '2026-03-31T09:59:59.000Z'),
      ].join('\n'),
    )
    try {
      const db = testDb(pathToFileURL(`${dir}/`))
      const rows = await db
        .select({ asin: basket.asin, state: basket.state })
        .from(basket)
        .orderBy(asc(basket.asin))
      expect(rows.map((r) => r.state)).toEqual(['linked', 'linked', 'linked', 'linked', 'sent'])
      expect(await db.select().from(fills)).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
