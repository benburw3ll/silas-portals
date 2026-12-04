// Physique's trend numbers (#942): one style for the server's line and the widget's chips.
import { describe, expect, it } from 'vitest'
import { signed } from '../format.ts'

describe('the trend numbers', () => {
  it('write one decimal with the true minus sign, and ± for nothing', () => {
    expect(signed(-1.84)).toBe('\u22121.8')
    expect(signed(0.4)).toBe('+0.4')
    expect(signed(-0.04)).toBe('\u00b10.0')
  })
})
