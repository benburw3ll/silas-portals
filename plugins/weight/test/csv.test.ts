// v0.1's weight-log.csv, read and written byte for byte. Synthetic weigh-ins only.
import { describe, expect, it } from 'vitest'
import { compareLog, csvFields, isDay, parseLog, renderLog } from '../server/csv.ts'

/** A file as v0.1 writes it: the widget's logged_at ('o', 7 digits), the hub's (3), and none. */
const V01 = [
  'date,weight_lbs,logged_at',
  '2026-03-01,180.0,2026-03-01T07:10:11.1234567-06:00',
  '2026-03-02,179.6,2026-03-02T07:05:00.123-06:00',
  '2026-03-04,179.1,',
  '',
].join('\n')

describe('the v0.1 weight log', () => {
  it('reads rows by column name, oldest first', () => {
    expect(parseLog(V01)).toEqual([
      { day: '2026-03-01', lbs: 180, loggedAt: '2026-03-01T07:10:11.1234567-06:00' },
      { day: '2026-03-02', lbs: 179.6, loggedAt: '2026-03-02T07:05:00.123-06:00' },
      { day: '2026-03-04', lbs: 179.1, loggedAt: '' },
    ])
  })

  it('writes it back byte for byte', () => {
    expect(renderLog(parseLog(V01))).toBe(V01)
    expect(renderLog([])).toBe('date,weight_lbs,logged_at\n')
  })

  it("keeps v0.1's rules: the last row for a day wins, bad rows are skipped", () => {
    const text = [
      '\uFEFFlogged_at,date,weight_lbs',
      'x,2026-03-02,181.0',
      'y,2026-03-01,180.5',
      'z,2026-03-02,180.8',
      ',2026-02-30,180',
      ',2026-03-03,',
      ',2026-03-04,heavy',
      ',2026-03-05, 179.9 ',
    ].join('\r\n')
    expect(parseLog(text)).toEqual([
      { day: '2026-03-01', lbs: 180.5, loggedAt: 'y' },
      { day: '2026-03-02', lbs: 180.8, loggedAt: 'z' },
      { day: '2026-03-05', lbs: 179.9, loggedAt: '' },
    ])
  })

  it('reads quoted fields the way Import-Csv does', () => {
    expect(csvFields('"2026-03-01","180.0","a ""b"", c"')).toEqual([
      '2026-03-01',
      '180.0',
      'a "b", c',
    ])
    expect([isDay('2026-02-28'), isDay('2026-02-29'), isDay('2026-3-1')]).toEqual([
      true,
      false,
      false,
    ])
  })

  it('compares its rendering with the file, naming the days that differ', () => {
    expect(compareLog(V01, parseLog(V01))).toEqual({ same: true, days: [] })
    const twice = `${V01}2026-03-02,179.7,later\n`
    expect(compareLog(twice, parseLog(twice))).toEqual({ same: false, days: ['2026-03-02'] })
    const crlf = V01.replaceAll('\n', '\r\n')
    expect(compareLog(crlf, parseLog(crlf))).toEqual({ same: false, days: [] })
    expect(compareLog(V01.replace('179.6', '179.60'), parseLog(V01))).toEqual({
      same: false,
      days: ['2026-03-02'],
    })
  })
})
