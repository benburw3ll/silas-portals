// The System page's job times (#821): short, with no seconds, and a word for the next day.
import { describe, expect, it } from 'vitest'
import { lastRan, lastRunLine, nextRun } from './SystemPage.tsx'

describe("a job's last run (#866)", () => {
  it('says so when it failed or timed out, and nothing otherwise', () => {
    expect(lastRunLine('error')).toBe('failed last run')
    expect(lastRunLine('timeout')).toBe('timed out last run')
    for (const quiet of ['ok', 'aborted', null]) expect(lastRunLine(quiet)).toBeNull()
  })
})

describe('when a job last ran (#1441)', () => {
  const now = new Date(2026, 0, 5, 22, 0, 0)
  const at = (day: number, hour: number, minute: number) =>
    new Date(2026, 0, day, hour, minute, 30).toISOString()

  it('says last ran, failed or timed out with the time, and nothing for a job that never ran', () => {
    expect(lastRan('ok', at(5, 10, 42), now)?.text).toMatch(/^last ran \d{1,2}:42/)
    expect(lastRan('ok', at(5, 10, 42), now)?.failed).toBe(false)
    expect(lastRan('error', at(5, 10, 42), now)?.text).toMatch(/^failed \d{1,2}:42/)
    expect(lastRan('error', at(5, 10, 42), now)?.failed).toBe(true)
    expect(lastRan('timeout', at(4, 9, 5), now)?.text).toMatch(/^timed out yesterday \d{1,2}:05/)
    expect(lastRan(null, null, now)).toBeNull()
  })
})

describe("a job's next run", () => {
  const now = new Date(2026, 0, 5, 22, 0, 0)
  const at = (day: number, hour: number, minute: number) =>
    new Date(2026, 0, day, hour, minute, 30).toISOString()

  it('is the time alone today, with no seconds', () => {
    const said = nextRun(at(5, 23, 7), now)
    expect(said).toMatch(/^\d{1,2}:07/)
    expect(said).not.toMatch(/:30/)
  })

  it('says tomorrow for the next day, and the date after that', () => {
    expect(nextRun(at(6, 0, 15), now)).toMatch(/^tomorrow \d{1,2}:15/)
    const later = nextRun(at(9, 3, 0), now)
    expect(later).toMatch(/9/)
    expect(later).not.toMatch(/tomorrow/)
  })

  it('says so when nothing is scheduled', () => {
    expect(nextRun(null, now)).toBe('not scheduled')
  })
})
