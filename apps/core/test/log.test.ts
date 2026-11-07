import { ActionError } from '@silas/sdk'
import fs from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { mkdir, readdir, readFile, symlink, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfigError } from '../src/config.ts'
import { startCore } from '../src/core.ts'
import { createLogger, errFields, flushLogger, LogRotation, pruneLogs } from '../src/log.ts'
import { tempHome, testConfig } from './helpers.ts'

// A test can make the rotation's rename fail, as a busy file or a full disk would.
const fsHooks = vi.hoisted(() => ({
  rename: null as ((from: string, to: string) => Promise<void>) | null,
}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof FsPromises>()
  return {
    ...real,
    rename: (from: string, to: string) => (fsHooks.rename ?? real.rename)(from, to),
  }
})

let dir: string
let cleanup: () => Promise<void>
beforeEach(async () => {
  ;({ home: dir, cleanup } = await tempHome())
})
afterEach(async () => {
  fsHooks.rename = null
  vi.useRealTimers()
  vi.restoreAllMocks()
  await cleanup()
})

interface Line {
  msg: string
  time: string
  err?: unknown
}
const lines = (text: string): Line[] =>
  text
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Line)
const msgs = async (file: string): Promise<string[]> =>
  lines(await readFile(file, 'utf8')).map((l) => l.msg)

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

describe('LogRotation', () => {
  const setup = (timeZone: string, maxBytes?: number) => {
    const file = join(dir, 'logs', 'core.log')
    const log = createLogger({ level: 'info', file, stdout: false })
    const rotation = new LogRotation({
      log,
      file,
      timeZone: () => timeZone,
      retentionDays: 14,
      ...(maxBytes === undefined ? {} : { maxBytes }),
    })
    return { file, log, rotation, dated: (name: string) => join(dir, 'logs', name) }
  }

  it("turns a running logger's file over at the owner's day turn, and keeps writing", async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    // 23:00 on the 4th in UTC+14, the owner's zone here.
    vi.setSystemTime(new Date('2030-03-04T09:00:00Z'))
    const { file, log, rotation, dated } = setup('Pacific/Kiritimati')
    log.info('before the turn')
    expect(await rotation.run()).toEqual({ rotated: null, deleted: 0, failed: 0 })

    // 00:30 on the 5th there, still the 4th in UTC: the owner's day turned.
    vi.setSystemTime(new Date('2030-03-04T10:30:00Z'))
    log.info('at the turn')
    expect(await rotation.run()).toEqual({ rotated: 'core-2030-03-04.log', deleted: 0, failed: 0 })
    log.info('after the turn')
    await flushLogger(log)

    // Every line in exactly one file: what was logged before the flush stays with its day.
    expect(await msgs(dated('core-2030-03-04.log'))).toEqual(['before the turn', 'at the turn'])
    expect(await msgs(file)).toEqual(['logs rotated', 'after the turn'])
    expect((await rotation.run()).rotated).toBeNull()
  })

  it('rotates sooner past maxBytes, with a free name for the same day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2030-03-04T12:00:00Z'))
    const { file, log, rotation, dated } = setup('UTC', 300)
    log.info('a'.repeat(400))
    expect((await rotation.run()).rotated).toBe('core-2030-03-04.log')
    log.info('b'.repeat(400))
    expect((await rotation.run()).rotated).toBe('core-2030-03-04.1.log')
    log.info('small')
    expect((await rotation.run()).rotated).toBeNull()
    await flushLogger(log)
    expect(await msgs(dated('core-2030-03-04.log'))).toEqual(['a'.repeat(400)])
    expect(await msgs(dated('core-2030-03-04.1.log'))).toEqual(['logs rotated', 'b'.repeat(400)])
    expect(await msgs(file)).toEqual(['logs rotated', 'small'])
  })

  it('keeps writing to core.log when the rename fails, and the next run rotates', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2030-03-04T12:00:00Z'))
    const { file, log, rotation } = setup('UTC')
    log.info('day one')
    vi.setSystemTime(new Date('2030-03-05T00:05:00Z'))
    fsHooks.rename = (from) =>
      Promise.reject(
        Object.assign(new Error(`EBUSY: resource busy or locked, rename '${from}'`), {
          code: 'EBUSY',
        }),
      )
    expect(await rotation.run()).toEqual({ rotated: null, deleted: 0, failed: 0 })
    log.info('still here')
    await flushLogger(log)
    const text = await readFile(file, 'utf8')
    expect(lines(text).map((l) => l.msg)).toEqual([
      'day one',
      "couldn't rotate the log",
      'still here',
    ])
    // The code, never the message with its path.
    expect(lines(text)[1]?.err).toEqual({ name: 'Error', code: 'EBUSY' })
    expect(text).not.toContain('resource busy')

    fsHooks.rename = null
    expect((await rotation.run()).rotated).toBe('core-2030-03-04.log')
  })

  it('loses no line when the new file cannot open, and reopens on the next run', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2030-03-04T12:00:00Z'))
    const { file, log, rotation, dated } = setup('UTC')
    log.info('day one')
    await flushLogger(log) // core.log is open before the next open fails
    vi.setSystemTime(new Date('2030-03-05T00:05:00Z'))
    // The rename works; opening the new core.log fails once, as a full disk would.
    vi.spyOn(fs, 'open').mockImplementationOnce((...args: unknown[]) => {
      const done = args.at(-1) as (err: Error) => void
      done(Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }))
    })
    expect((await rotation.run()).rotated).toBeNull()
    log.info('while it could not open')
    await flushLogger(log)

    expect((await rotation.run()).rotated).toBeNull()
    log.info('back in core.log')
    await flushLogger(log)
    expect(await msgs(dated('core-2030-03-04.log'))).toEqual([
      'day one',
      "couldn't rotate the log",
      'while it could not open',
    ])
    expect(await msgs(file)).toEqual(['back in core.log'])
  })
})

describe('pruneLogs', () => {
  it('deletes only rotated logs past the retention, never a link, a folder or another file', async () => {
    const logs = join(dir, 'logs')
    await mkdir(logs)
    const now = new Date('2030-03-20T12:00:00Z')
    const names = [
      'core.log',
      'core-2030-03-05.log',
      'core-2030-03-05.4.log',
      'core-2030-03-06.log',
      'core-2030-03-20.log',
      'core.1.log',
      'core.2.log',
      'core-2030-02-30.log',
      'core-old.log',
      'Core-2030-01-01.log',
      'core-2030-01-01.log.bak',
      'xcore-2030-01-01.log',
      'notes.txt',
    ]
    for (const name of names) await writeFile(join(logs, name), 'x')
    const days = (n: number) => new Date(now.getTime() - n * 86_400_000)
    for (const name of names) await utimes(join(logs, name), days(15), days(15))
    await utimes(join(logs, 'core.1.log'), days(13), days(13))
    // Named for an old day but written today: just rotated, or still being written. It stays.
    await writeFile(join(logs, 'core-2030-03-01.log'), 'x')
    await utimes(join(logs, 'core-2030-03-01.log'), now, now)
    names.push('core-2030-03-01.log')
    // A folder, a folder link and a file one level down, each named like an old rotated log.
    const outside = join(dir, 'outside')
    await mkdir(outside)
    await writeFile(join(outside, 'keep.txt'), 'x')
    await mkdir(join(logs, 'core-2030-01-02.log'))
    await symlink(outside, join(logs, 'core-2030-01-03.log'), 'junction')
    await mkdir(join(logs, 'sub'))
    await writeFile(join(logs, 'sub', 'core-2030-01-04.log'), 'x')
    const extra = ['core-2030-01-02.log', 'core-2030-01-03.log', 'sub']
    // A file link where the OS lets the test make one (Windows needs developer mode).
    const linked = await symlink(join(outside, 'keep.txt'), join(logs, 'core-2030-01-05.log'))
      .then(() => true)
      .catch(() => false)
    if (linked) extra.push('core-2030-01-05.log')

    expect(await pruneLogs(logs, { today: '2030-03-20', now, retentionDays: 14 })).toEqual({
      deleted: 3,
      failed: 0,
    })
    const gone = ['core-2030-03-05.log', 'core-2030-03-05.4.log', 'core.2.log']
    const kept = [...names.filter((n) => !gone.includes(n)), ...extra]
    expect((await readdir(logs)).sort()).toEqual(kept.sort())
    expect(await readdir(join(logs, 'sub'))).toEqual(['core-2030-01-04.log'])
    expect(await readFile(join(outside, 'keep.txt'), 'utf8')).toBe('x')
  })

  it('refuses a retention outside 1 to 365 days and deletes nothing', async () => {
    const logs = join(dir, 'logs')
    await mkdir(logs)
    await writeFile(join(logs, 'core-2000-01-01.log'), 'x')
    const now = new Date('2030-03-20T12:00:00Z')
    for (const retentionDays of [0, -1, 366, 1.5, Number.NaN]) {
      await expect(pruneLogs(logs, { today: '2030-03-20', now, retentionDays })).rejects.toThrow(
        RangeError,
      )
    }
    expect(await readdir(logs)).toEqual(['core-2000-01-01.log'])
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

describe('core.logRotate in a running core', () => {
  it("turns the log over at the day's turn, and core keeps writing to the new file", async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2030-03-04T22:00:00Z'))
    const core = await startCore(testConfig(dir, { logLevel: 'info' }), { stdout: false })
    try {
      await core.profile.update({ timeZone: 'UTC' })
      const jobs = await core.scheduler.list()
      expect(jobs.find((j) => j.name === 'core.logRotate')).toMatchObject({ schedule: '0 * * * *' })

      // The scheduler's own clock check, just past midnight.
      vi.setSystemTime(new Date('2030-03-05T00:00:30Z'))
      core.scheduler.tick()
      await core.scheduler.idle()
      core.log.info('after the turn')
      await flushLogger(core.log)

      // The start's lines moved aside under their day; only the new day's lines are in core.log.
      const old = lines(await readFile(join(core.paths.logs, 'core-2030-03-04.log'), 'utf8'))
      expect(old[0]?.time).toMatch(/^2030-03-04T22:00/)
      expect(old.map((l) => l.msg)).not.toContain('after the turn')
      const now = lines(await readFile(core.paths.logFile, 'utf8'))
      expect(now.map((l) => l.msg)).toEqual(
        expect.arrayContaining(['logs rotated', 'after the turn']),
      )
      expect(now.every((l) => l.time.startsWith('2030-03-05'))).toBe(true)
    } finally {
      await core.stop('test done')
    }
  })
})
