// `cli telegram status` is a read (#960): on a home with no master key it answers and writes
// none. A command that changes something still makes the key it needs.
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startCore } from '../src/core.ts'
import { setTelegramMode, telegramStatus } from '../src/ops/telegram.ts'
import { resolvePaths } from '../src/paths.ts'
import { testConfig } from './helpers.ts'

describe('cli telegram status on a home with no master key', () => {
  let home: string

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'silas-tg-key-'))
  })

  afterEach(async () => {
    await rm(home, { recursive: true, force: true })
  })

  it('answers as not set up and writes no key; disable still makes one', async () => {
    const config = testConfig(home)
    const key = resolvePaths(home).devMasterKey
    // The command wants a database, so core starts once; then the key core made is taken away.
    await (await startCore(config, { stdout: false })).stop('prepared')
    await rm(key, { force: true })

    const status = await telegramStatus(config)
    expect(status).toMatchObject({ tokenStored: false, chatSet: false, live: null })
    expect(existsSync(key)).toBe(false)

    await setTelegramMode(config, 'off')
    expect(existsSync(key)).toBe(true)
  })
})
