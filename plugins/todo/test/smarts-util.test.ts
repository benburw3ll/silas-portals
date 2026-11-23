import { describe, expect, it } from 'vitest'
import { cutLine } from '../server/smarts-util.ts'

describe('cutLine', () => {
  it('puts a text on one line and cuts it with no mark', () => {
    expect(cutLine('  Example \n task  ', 40)).toBe('Example task')
    expect(cutLine('Example task with a long name', 13)).toBe('Example task')
  })

  it('never leaves half an emoji at the cut', () => {
    // The emoji's two halves are at 7 and 8: a plain cut to 8 would keep only the first.
    expect(cutLine('Example😀 task', 8)).toBe('Example')
    expect(cutLine('Example😀 task', 9)).toBe('Example😀')
  })
})
