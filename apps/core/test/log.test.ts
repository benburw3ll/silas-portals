import fs from 'node:fs'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createLogger, flushLogger, rotateLog } from '../src/log.ts'
import { tempHome } from './helpers.ts'

let dir: string
let cleanup: () => Promise<void>
beforeEach(async () => {
  ;({ home: dir, cleanup } = await tempHome())
})
afterEach(async () => {
  vi.restoreAllMocks()
  await cleanup()
})

describe('flushLogger', () => {
  it('waits for writes still in flight, before and after the file opens', async () => {
    // Hold each file write back, as a busy machine can, so returning early shows every time.
    const write = fs.write
    vi.spyOn(fs, 'write').mockImplementation((...args: unknown[]) => {
      setTimeout(() => {
        Reflect.apply(write, fs, args)
      }, 50)
    })

    const file = join(dir, 'logs', 'core.log')
    const log = createLogger({ level: 'info', file, stdout: false })
    log.info('before open')
    await flushLogger(log)
    expect(await readFile(file, 'utf8')).toContain('"msg":"before open"')

    log.info('after open')
    await flushLogger(log)
    expect(await readFile(file, 'utf8')).toContain('"msg":"after open"')
  })
})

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
