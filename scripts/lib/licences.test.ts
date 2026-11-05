import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkLicences, licenceProblem, packagesOf } from './licences.ts'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'wb-licences-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

/** A package in a pnpm-style store folder, with one module; returns that module's path. */
async function pkg(name: string, manifest: Record<string, unknown>): Promise<string> {
  const root = join(
    dir,
    'node_modules',
    '.pnpm',
    `${name.replace('/', '+')}@x`,
    'node_modules',
    name,
  )
  await mkdir(join(root, 'lib'), { recursive: true })
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({ name, version: '1.0.0', ...manifest }),
  )
  await writeFile(join(root, 'lib', 'index.js'), '')
  return join(root, 'lib', 'index.js')
}

describe('the licence check', () => {
  it('fails the real ffmpeg-for-homebridge and copyleft code, and passes permissive code', async () => {
    const modules = [
      // As published (2.2.2): no "license" field, and it ships GPL ffmpeg builds.
      await pkg('ffmpeg-for-homebridge', { version: '2.2.2' }),
      await pkg('gpl-lib', { license: 'GPL-3.0-or-later' }),
      await pkg('@scope/dual', { license: '(MIT OR GPL-2.0)' }),
      await pkg('mit-lib', { license: 'MIT' }),
      await pkg('reviewed', { license: 'SEE LICENSE IN LICENSE.txt' }),
      join(dir, 'app', 'src', 'main.ts'), // first party: nearest package.json is the app's
    ]
    await mkdir(join(dir, 'app'), { recursive: true })
    await writeFile(join(dir, 'app', 'package.json'), '{"name":"@widgetbutler/app"}')

    const packages = await packagesOf(modules, (name) => name.startsWith('@widgetbutler/'))
    const exceptions = [
      { package: 'reviewed@1.0.0', license: 'SEE LICENSE IN LICENSE.txt', reason: 'reviewed' },
    ]
    expect(checkLicences(packages.values(), exceptions)).toEqual([
      expect.objectContaining({ name: 'ffmpeg-for-homebridge', problem: 'no licence declared' }),
      expect.objectContaining({
        name: 'gpl-lib',
        problem: 'not a permissive licence: GPL-3.0-or-later',
      }),
    ])
    expect(packages.size).toBe(5)

    // The rest of the rules, on the expression alone.
    for (const bad of [
      'AGPL-3.0',
      'LGPL-2.1',
      'SSPL-1.0',
      'MPL-2.0',
      'UNLICENSED',
      'MIT AND GPL-2.0',
      '(MIT',
    ]) {
      expect(licenceProblem(bad)).not.toBeNull()
    }
    for (const ok of [
      'ISC',
      'Apache-2.0 WITH LLVM-exception',
      '(BSD-3-Clause OR GPL-2.0)',
      'MIT AND Zlib',
    ]) {
      expect(licenceProblem(ok)).toBeNull()
    }
  })
})
