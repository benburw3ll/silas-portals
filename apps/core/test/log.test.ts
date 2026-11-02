import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { rotateLog } from '../src/log.ts'
import { tempHome } from './helpers.ts'

let dir: string
let cleanup: () => Promise<void>
beforeEach(async () => {
  ;({ home: dir, cleanup } = await tempHome())
})
afterEach(() => cleanup())

describe('rotateLog', () => {
  it('leaves small or missing files alone', async () => {
    const file = join(dir, 'core.log')
    expect(await rotateLog(file, { maxBytes: 10, keep: 2 })).toBe(false)
    await writeFile(file, 'small')
    expect(await rotateLog(file, { maxBytes: 10, keep: 2 })).toBe(false)
    expect(await readdir(dir)).toEqual(['core.log'])
  })

  it('shifts old files and drops the oldest beyond keep', async () => {
    const file = join(dir, 'core.log')
    for (const gen of ['first', 'second', 'third']) {
      await writeFile(file, gen.repeat(10))
      await rotateLog(file, { maxBytes: 10, keep: 2 })
    }
    expect((await readdir(dir)).sort()).toEqual(['core.1.log', 'core.2.log'])
    expect(await readFile(join(dir, 'core.1.log'), 'utf8')).toBe('third'.repeat(10))
    expect(await readFile(join(dir, 'core.2.log'), 'utf8')).toBe('second'.repeat(10))
  })
})
