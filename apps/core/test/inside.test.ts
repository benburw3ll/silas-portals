// The shared inside check (#959): a folder whose name starts with two dots is inside its parent,
// for the backup folder and for the install's stage alike. The backup folder and a portal's
// folder are checked with links and junctions followed too, and the doctor warns about one
// stored before that check.
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { writeFolder } from '../src/backup/settings.ts'
import { startCore } from '../src/core.ts'
import { backupFolder } from '../src/ops/backup.ts'
import { withDatabase } from '../src/ops/database.ts'
import { doctor } from '../src/ops/doctor.ts'
import { isInside } from '../src/ops/inside.ts'
import { refuseOwnFolder } from '../src/ops/install.ts'
import { pluginFolder } from '../src/ops/plugins.ts'
import { writePortalFolder } from '../src/plugins/folders.ts'
import { examplePlugin, testConfig } from './helpers.ts'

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

  it('refuses a backup or portal folder that is a junction into the data home, and the doctor warns about a stored one', async () => {
    const config = testConfig(home)
    await (await startCore(config, { stdout: false })).stop('prepared')
    const outside = await mkdtemp(join(tmpdir(), 'silas-outside-'))
    try {
      await mkdir(join(home, 'inner'))
      // Outside the home by name, inside it on disk.
      const link = join(outside, 'jx')
      await symlink(join(home, 'inner'), link, 'junction')
      await expect(backupFolder(config, link)).rejects.toThrow(/outside the data home/)
      const plugins = [examplePlugin]
      await expect(pluginFolder(config, 'example', link, plugins)).rejects.toThrow(/data home/)
      // A folder outside it is still taken.
      expect(await backupFolder(config, outside)).toBe(outside)

      // Stored before the check: the doctor says where it leads.
      await withDatabase(config, async (db) => {
        await writeFolder(db, link)
        await writePortalFolder(db, 'example', link)
      })
      const checks = await doctor(config, { plugins, nodeVersion: '26.13.0', platform: 'linux' })
      for (const name of ['Backup folder', 'Portal folders']) {
        const check = checks.find((c) => c.name === name)
        expect(check?.level, name).toBe('warn')
        expect(check?.detail, name).toMatch(/leads into the data home/)
      }
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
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
