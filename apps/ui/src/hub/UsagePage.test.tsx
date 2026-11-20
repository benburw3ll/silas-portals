// The Usage page's pure rules: a cap's bar (#818), a refused cap in the form's words (#865), and
// a caller by its name (#867).
import { describe, expect, it } from 'vitest'
import { callerName, capBar, capsRefusal, outOfRange } from './UsagePage.tsx'

describe('a cap bar', () => {
  it('is empty and quiet with nothing spent', () => {
    expect(capBar(0, 1, 80)).toEqual({ value: 0, tone: 'neutral', near: false })
  })

  it('is amber from the warning line, and red and full at the cap', () => {
    expect(capBar(0.79, 1, 80).tone).toBe('neutral')
    expect(capBar(0.8, 1, 80)).toEqual({ value: 80, tone: 'warn', near: true })
    expect(capBar(1, 1, 80)).toEqual({ value: 100, tone: 'bad', near: true })
    expect(capBar(3, 1, 80).value).toBe(100)
  })

  it('shows a cap of zero full and quiet', () => {
    expect(capBar(0, 0, 80)).toEqual({ value: 100, tone: 'neutral', near: false })
  })
})

describe('a refused cap', () => {
  const caps = { dailyUsd: 1, monthlyUsd: 15, totalUsd: null, callerDailyUsd: 0.5, warnPct: 80 }

  it('is refused in the form, by the label, before anything is sent', () => {
    expect(outOfRange(caps)).toBeNull()
    expect(outOfRange({ ...caps, dailyUsd: -5 })).toBe("Daily cap ($): can't be below 0.")
    expect(outOfRange({ ...caps, totalUsd: -1 })).toBe("Total cap ($): can't be below 0.")
    for (const warnPct of [0, 101, 12.5]) {
      expect(outOfRange({ ...caps, warnPct })).toBe(
        'Warn at (% of a cap): a whole number from 1 to 100.',
      )
    }
  })

  it("shows core's own refusal under the field's label", () => {
    expect(capsRefusal('AI cap "dailyUsd": Too big: expected number to be <=50.')).toBe(
      "Daily cap ($): can't be above 50.",
    )
    expect(capsRefusal('An invented refusal.')).toBe('An invented refusal.')
    expect(capsRefusal('AI cap "zorbulon": no.')).toBe('AI cap "zorbulon": no.')
  })
})

describe('a caller', () => {
  it("is a portal's name, Silas for the assistant, and else its key", () => {
    const names = new Map([['zorb-scale', 'Example Scale']])
    // As core keys them: `core:<caller>`.
    expect(callerName('core:zorb-scale', names)).toBe('Example Scale')
    expect(callerName('core:assistant', names)).toBe('Silas')
    expect(callerName('core:zorbulon', names)).toBeNull()
  })
})
