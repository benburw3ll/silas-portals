// The weight log export, in v0.1's format. Synthetic weigh-ins only.
import { describe, expect, it } from 'vitest'
import { renderLog } from '../server/csv.ts'

describe('the weight log export', () => {
  it('writes rows oldest first, one decimal, logged_at as stored', () => {
    expect(
      renderLog([
        { day: '2026-03-02', lbs: 179.6, loggedAt: '2026-03-02T07:05:00.123-06:00' },
        { day: '2026-03-01', lbs: 180, loggedAt: '' },
      ]),
    ).toBe(
      'date,weight_lbs,logged_at\n2026-03-01,180.0,\n2026-03-02,179.6,2026-03-02T07:05:00.123-06:00\n',
    )
    expect(renderLog([])).toBe('date,weight_lbs,logged_at\n')
  })
})
