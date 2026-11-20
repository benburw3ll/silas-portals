import { describe, expect, it } from 'vitest'
import { namesPaths } from './lint-args.ts'

const exists = (arg: string) => ['plugins/hue', '.eslintcache', 'eslint.config.js'].includes(arg)

describe('namesPaths', () => {
  it('sees a file or folder to lint', () => {
    expect(namesPaths(['--fix', 'plugins/hue'], exists)).toBe(true)
  })

  it("doesn't take an option's value for a path, even one that exists", () => {
    expect(namesPaths(['--cache-location', '.eslintcache'], exists)).toBe(false)
    expect(namesPaths(['-c', 'eslint.config.js', '--fix'], exists)).toBe(false)
    expect(namesPaths(['--fix', 'nowhere'], exists)).toBe(false)
  })
})
