// `cli assistant turns|marks` (ADR-0065, #1201): a refused flag or value is named before the
// usage, so the owner sees which one to fix.
import { describe, expect, it } from 'vitest'
import {
  MARKS_USAGE,
  parseForgetArgs,
  parseMarksArgs,
  parseTurnsArgs,
  TURNS_USAGE,
} from '../src/ops/turns.ts'

const refusal = (run: () => unknown): string => {
  try {
    run()
  } catch (err) {
    return (err as Error).message
  }
  throw new Error('not refused')
}

describe('cli assistant turns and marks', () => {
  it('names the flag and the value it refuses, then the usage', () => {
    const cases: [() => unknown, RegExp, string][] = [
      [() => parseTurnsArgs(['--limit', '-1']), /--limit .*"-1"/, TURNS_USAGE],
      [() => parseTurnsArgs(['--limit', 'abc']), /--limit .*"abc"/, TURNS_USAGE],
      [() => parseTurnsArgs(['--since', 'garbage']), /--since .*"garbage"/, TURNS_USAGE],
      [() => parseTurnsArgs(['--bogus', 'x']), /Unknown flag --bogus\./, TURNS_USAGE],
      [() => parseTurnsArgs(['--chat']), /--chat needs a value\./, TURNS_USAGE],
      [() => parseForgetArgs(['--before', 'soon']), /--before .*"soon"/, TURNS_USAGE],
      [() => parseMarksArgs(['--days', '-3']), /--days .*"-3"/, MARKS_USAGE],
    ]
    for (const [run, why, usage] of cases) {
      const message = refusal(run)
      expect(message).toMatch(why)
      expect(message.endsWith(usage)).toBe(true)
    }
  })

  it('still takes what it took', () => {
    expect(parseTurnsArgs(['--limit', '20', '--since', '7d', '--marked'])).toMatchObject({
      limit: 20,
      since: '7d',
      marked: true,
    })
    expect(parseMarksArgs(['--open', '--days', '3'])).toEqual({ open: true, days: 3 })
  })
})
