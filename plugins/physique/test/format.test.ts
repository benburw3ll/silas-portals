// Physique's trend numbers (#942): one style for the server's line and the widget's chips.
import { describe, expect, it } from 'vitest'
import { signed, signedPerWeek } from '../format.ts'

describe('the trend numbers', () => {
  it('write one decimal with the true minus sign, and ± for nothing', () => {
    expect(signed(-1.84)).toBe('\u22121.8')
    expect(signed(0.4)).toBe('+0.4')
    expect(signed(-0.04)).toBe('\u00b10.0')
  })

  it('write a change a week in two decimals only when one rounds to 0.0', () => {
    expect(signedPerWeek(-0.47)).toBe('\u22120.5')
    expect(signedPerWeek(-0.04)).toBe('\u22120.04')
    expect(signedPerWeek(0.001)).toBe('\u00b10.00')
  })
})
