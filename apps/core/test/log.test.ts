import { ActionError } from '@silas/sdk'
import fs from 'node:fs'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfigError } from '../src/config.ts'
import { createLogger, errFields, flushLogger, rotateLog } from '../src/log.ts'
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

const lines = (text: string): { msg: string; err?: unknown }[] =>
  text
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { msg: string; err?: unknown })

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

describe('errFields', () => {
  it("keeps an outside error's name, code and status, never its text, body, cause or stack", () => {
    const err = Object.assign(new Error('Zorbulon said something'), {
      code: 'E_ZORBULON',
      status: 503,
      response: { data: 'Zorbulon' },
      cause: new Error('Zorbulon'),
    })
    expect(errFields(err)).toEqual({ name: 'Error', code: 'E_ZORBULON', status: 503 })
    expect(errFields(new TypeError('Zorbulon'))).toEqual({ name: 'TypeError' })
  })

  it("keeps ConfigError's short message, and never an ActionError's (a portal's text)", () => {
    const portal = new ActionError('bridge_down', 'The bridge said: Zorbulon', 503)
    expect(errFields(portal)).toEqual({ name: 'ActionError', code: 'bridge_down', status: 503 })
    const long = errFields(new ConfigError('x'.repeat(1_000)))
    expect(long).toEqual({ name: 'ConfigError', message: 'x'.repeat(200) })
  })

  it('lets only short identifiers and a status number through', () => {
    const odd = {
      name: 'n'.repeat(10_000),
      code: { nested: 'Zorbulon' },
      status: '500',
      message: 'Zorbulon',
    }
    expect(errFields(odd)).toEqual({ name: 'Error' })
    expect(errFields({ name: 'Zorbulon at lat 0 lon 0', code: 42, status: 1e9 })).toEqual({
      name: 'Error',
    })
    // Value-shaped strings: a number, a dashed token.
    expect(errFields({ name: '97.4321', code: 'zorbulon-secret-0000' })).toEqual({ name: 'Error' })
    const throwing = Object.defineProperty({}, 'name', {
      get: () => {
        throw new Error('Zorbulon')
      },
    })
    expect(errFields(throwing)).toEqual({ name: 'Error' })
    expect(errFields('Zorbulon')).toEqual({ name: 'string' })
    expect(errFields(null)).toEqual({ name: 'Error' })
  })

  it('reaches the log line as it is, with no type or stack added', async () => {
    const file = join(dir, 'logs', 'core.log')
    const log = createLogger({ level: 'info', file, stdout: false })
    log.error({ err: errFields(new ConfigError('Bad setting.')) }, 'core')
    log.error({ err: errFields(new Error('Zorbulon')) }, 'outside')
    await flushLogger(log)
    const [core, outside] = lines(await readFile(file, 'utf8'))
    expect(core?.err).toEqual({ name: 'ConfigError', message: 'Bad setting.' })
    expect(outside?.err).toEqual({ name: 'Error' })
  })
})
