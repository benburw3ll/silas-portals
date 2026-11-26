// The shared inside check (#959): a folder whose name starts with two dots is inside its parent,
// for the backup folder and for the install's stage alike.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startCore } from '../src/core.ts'
import { backupFolder } from '../src/ops/backup.ts'
import { isInside } from '../src/ops/inside.ts'
import { refuseOwnFolder } from '../src/ops/install.ts'
import { testConfig } from './helpers.ts'

describe('isInside', () => {
  const home = resolve('some-home')

  it('counts the folder itself and anything under it, a two-dot name too', () => {
    expect(isInside(home, home)).toBe(true)
    expect(isInside(join(home, 'a', 'b'), home)).toBe(true)
    expect(isInside(join(home, '..bak'), home)).toBe(true)
    expect(isInside(join(home, '..'), home)).toBe(false)
    expect(isInside(join(home, '..', 'x'), home)).toBe(false)
    expect(isInside(dirname(home), home)).toBe(false)
  })
})

describe('the commands that ask it', () => {
  let home: string

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'silas-inside-'))
  })

  afterEach(async () => {
    await rm(home, { recursive: true, force: true })
  })

  it('cli backup folder refuses a two-dot folder in the data home', async () => {
    const config = testConfig(home)
    // The command wants a database: core starts once and stops.
    await (await startCore(config, { stdout: false })).stop('prepared')
    await expect(backupFolder(config, join(home, '..bak'))).rejects.toThrow(/outside the data home/)
    await expect(backupFolder(config, join(home, 'bak'))).rejects.toThrow(/outside the data home/)
  })

  it('an install refuses a stage that is a two-dot folder in the install folder', () => {
    const install = join(home, 'install')
    const cwd = join(home, 'elsewhere')
    expect(() => {
      refuseOwnFolder(join(install, '..stage'), install, cwd)
    }).toThrow(/overlaps it/)
    expect(() => {
      refuseOwnFolder(join(install, '..', 'stage'), install, cwd)
    }).not.toThrow()
    expect(() => {
      refuseOwnFolder(join(home, 'stage'), install, join(install, '..x'))
    }).toThrow(/current folder is inside the install folder/)
  })
})
