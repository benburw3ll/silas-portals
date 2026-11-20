import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { selftestReport } from './selftest-report.ts'

const base = resolve('/', 'repo')

describe('selftestReport', () => {
  it('makes a relative report path absolute, so the shell and the script name one file', () => {
    expect(selftestReport(['--portals', '3', '--selftest', 'report.json'], base)).toEqual({
      args: ['--portals', '3', '--selftest', join(base, 'report.json')],
      report: join(base, 'report.json'),
    })
  })

  it('keeps an absolute path, and passes the arguments on when there is no self-test', () => {
    const elsewhere = resolve('/', 'tmp', 'r.json')
    expect(selftestReport(['--selftest', elsewhere], base).report).toBe(elsewhere)
    expect(selftestReport(['--quit'], base)).toEqual({ args: ['--quit'], report: undefined })
    // A --selftest with no path goes to the shell as given; it refuses it with its own message.
    expect(selftestReport(['--selftest'], base)).toEqual({
      args: ['--selftest'],
      report: undefined,
    })
  })
})
