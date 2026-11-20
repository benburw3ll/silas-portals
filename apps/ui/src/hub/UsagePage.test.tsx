// The Usage page's cap bars (#818): a bar fills as money is spent and is never green.
import { describe, expect, it } from 'vitest'
import { capBar } from './UsagePage.tsx'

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

  it('reads a cap of zero as reached', () => {
    expect(capBar(0, 0, 80)).toEqual({ value: 100, tone: 'bad', near: false })
  })
})
