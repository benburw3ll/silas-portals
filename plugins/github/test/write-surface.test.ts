// ADR-0067 decision 2: one file of the portal's server makes its writes to GitHub. Any other
// file that names a write method fails here.
import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const SERVER = new URL('../server/', import.meta.url)
const WRITES = [
  /method\s*:/,
  /["'`]PATCH["'`]/,
  /["'`]POST["'`]/,
  /["'`]PUT["'`]/,
  /["'`]DELETE["'`]/,
  /graphql/i,
]

describe('the write surface', () => {
  it('names a write method in server/writes.ts alone', () => {
    const files = readdirSync(SERVER).filter((f) => f.endsWith('.ts'))
    expect(files).toContain('writes.ts')
    const named = files
      .filter((f) => f !== 'writes.ts')
      .flatMap((f) => {
        const text = readFileSync(new URL(f, SERVER), 'utf8')
        return WRITES.filter((p) => p.test(text)).map((p) => `${f}: ${p.source}`)
      })
    expect(named).toEqual([])
    expect(readFileSync(new URL('writes.ts', SERVER), 'utf8')).toMatch(/method\s*:/)
  })
})
