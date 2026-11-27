// ADR-0067 decision 2: one file of the portal's server makes its writes to GitHub. Any other
// file that names a write method fails here.
import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { WRITE_KINDS } from '../server/schema.ts'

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

  it('makes these kinds of write and no other: the moves, and the deletes of ADR-0072', () => {
    const text = readFileSync(new URL('writes.ts', SERVER), 'utf8')
    const cases = [...text.matchAll(/case '([a-z-]+)':/g)].map((m) => m[1])
    expect(cases).toEqual([
      'card-lane',
      'card-place',
      'issue-milestone',
      'issue-place',
      'issue-close',
      'issue-unlink',
      'issue-drop',
      'milestone-delete',
    ])
    expect([...WRITE_KINDS]).toEqual(cases)
    // A delete never deletes an issue for good: the two DELETEs are a sub-issue's link to its
    // card and a milestone.
    const deletes = [...text.matchAll(/method: 'DELETE',\s*path: `([^`]*)`/g)].map((m) => m[1])
    expect(text.match(/method: 'DELETE'/g)).toHaveLength(2)
    expect(deletes).toHaveLength(2)
    expect(deletes[0]).toMatch(/^\/repos\/\$\{repo\(w\.repo\)\}\/issues\/\$\{[^}]+\}\/sub_issue$/)
    expect(deletes[1]).toMatch(/^\/repos\/\$\{repo\(w\.repo\)\}\/milestones\/\$\{[^}]+\}$/)
  })
})
