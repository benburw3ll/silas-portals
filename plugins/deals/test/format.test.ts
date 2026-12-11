// What the owner types as an amount: thousands separators and decimal commas.
import { describe, expect, it } from 'vitest'
import { parsePaid } from '../ui/format.ts'

describe('parsePaid', () => {
  it('reads a comma before three digits as thousands', () => {
    expect(parsePaid('1,299')).toBe(1299)
    expect(parsePaid('$3,500')).toBe(3500)
    expect(parsePaid('1.299,00')).toBe(1299)
  })

  it('keeps a decimal comma and a plain decimal point', () => {
    expect(parsePaid('12,99')).toBe(12.99)
    expect(parsePaid('0,299')).toBe(0.299)
    expect(parsePaid('1,299.99')).toBe(1299.99)
    expect(parsePaid('$12.99')).toBe(12.99)
    expect(parsePaid('')).toBeUndefined()
    expect(parsePaid('abc')).toBeNull()
  })
})
