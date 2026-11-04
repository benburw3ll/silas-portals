// Plugins' one-way exports (ADR-0012): atomic writes into every export folder with a .bak, no
// rewrite when nothing changed, nothing in shadow mode, and a failing folder that doesn't stop
// the others. Synthetic content only.
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startCore } from '../src/core.ts'
import { defaultExportFolders, ExportService, homeExportFolders } from '../src/plugins/exports.ts'
import { silentLogger, testApp, testConfig } from './helpers.ts'

let tmp: string
let a: string
let b: string
beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'wb-exports-'))
  a = join(tmp, 'a')
  b = join(tmp, 'b')
  await mkdir(a)
  await mkdir(b)
})
afterEach(async () => {
  await rm(tmp, { recursive: true, force: true })
})

const service = (folders: string[]) =>
  new ExportService({ folders: () => folders, log: silentLogger() })
const text = (file: string) => readFile(file, 'utf8')

describe('defaultExportFolders', () => {
  it('is Documents, plus OneDrive when it exists and does not hold Documents', async () => {
    const home = join(tmp, 'home')
    const docs = join(home, 'Documents')
    expect(defaultExportFolders({}, home)).toEqual([docs])
    expect(defaultExportFolders({ OneDrive: a }, home)).toEqual([docs, a])
    expect(defaultExportFolders({ OneDrive: join(tmp, 'gone') }, home)).toEqual([docs])
    await mkdir(home)
    expect(defaultExportFolders({ OneDrive: home }, home)).toEqual([docs])
    expect(defaultExportFolders({ OneDrive: '' }, home)).toEqual([docs])
  })

  it('is only for the real data home: any other exports into its own folder', async () => {
    expect(homeExportFolders(a, true)).toEqual(defaultExportFolders())
    expect(homeExportFolders(a, false)).toEqual([join(a, 'exports')])
    const core = await startCore(testConfig(b), { stdout: false })
    try {
      expect(core.profile.exportFolders()).toEqual([join(b, 'exports')])
      // Core makes a dev home's own export folder, so its exports land.
      expect((await stat(join(b, 'exports'))).isDirectory()).toBe(true)
    } finally {
      await core.stop('test')
    }
  })
})

describe('ExportService', () => {
  it('writes into every folder, under the plugin’s name, and skips unchanged files', async () => {
    const ex = service([a, b]).forPlugin('notes', 'Notes', 'write')
    expect(await ex.write('log/notes.csv', 'one\n')).toEqual([
      { folder: 0, status: 'written' },
      { folder: 1, status: 'written' },
    ])
    expect(await text(join(a, 'Notes', 'log', 'notes.csv'))).toBe('one\n')
    expect(await text(join(b, 'Notes', 'log', 'notes.csv'))).toBe('one\n')

    const before = (await stat(join(a, 'Notes', 'log', 'notes.csv'))).mtimeMs
    expect(await ex.write('log/notes.csv', new TextEncoder().encode('one\n'))).toEqual([
      { folder: 0, status: 'unchanged' },
      { folder: 1, status: 'unchanged' },
    ])
    expect((await stat(join(a, 'Notes', 'log', 'notes.csv'))).mtimeMs).toBe(before)

    await ex.write('log/notes.csv', 'two\n')
    expect(await text(join(a, 'Notes', 'log', 'notes.csv'))).toBe('two\n')
    expect(await text(join(a, 'Notes', 'log', 'notes.csv.bak'))).toBe('one\n')
    await expect(stat(join(a, 'Notes', 'log', 'notes.csv.tmp'))).rejects.toThrow()
  })

  it('reads from the first folder only, in any mode', async () => {
    await service([a, b]).forPlugin('notes', 'Notes', 'write').write('x.txt', 'hi')
    const shadow = service([a, b]).forPlugin('notes', 'Notes', 'shadow')
    expect(new TextDecoder().decode((await shadow.read('x.txt')) ?? undefined)).toBe('hi')
    expect(await shadow.read('missing.txt')).toBeNull()
    expect(await service([]).forPlugin('notes', 'Notes', 'write').read('x.txt')).toBeNull()
  })

  it('refuses to write in shadow mode', async () => {
    const ex = service([a]).forPlugin('notes', 'Notes', 'shadow')
    await expect(ex.write('x.txt', 'hi')).rejects.toMatchObject({ code: 'read_only', status: 409 })
    await expect(stat(join(a, 'Notes'))).rejects.toThrow()
  })

  it.each(['../x.txt', 'a/../../x.txt', 'C:\\x.txt', '/x.txt', '', 'a//b', 'con:x', 'a./b'])(
    'refuses the path %j',
    async (path) => {
      const ex = service([a]).forPlugin('notes', 'Notes', 'write')
      await expect(ex.write(path, 'hi')).rejects.toThrow(/Export path/)
    },
  )

  it('reports a missing folder and still writes the others', async () => {
    const gone = join(tmp, 'gone')
    const ex = service([gone, b]).forPlugin('notes', 'Notes', 'write')
    expect(await ex.write('x.txt', 'hi')).toEqual([
      { folder: 0, status: 'failed', error: 'missing' },
      { folder: 1, status: 'written' },
    ])
    await expect(stat(gone)).rejects.toThrow()
    expect(await text(join(b, 'Notes', 'x.txt'))).toBe('hi')
  })

  it('writes nothing anywhere with no folders', async () => {
    expect(await service([]).forPlugin('notes', 'Notes', 'write').write('x.txt', 'hi')).toEqual([])
  })
})

describe('GET /v1/profile and export folders', () => {
  it('shows them, and the ones in use, to admins only', async () => {
    const t = await testApp()
    const widget = await t.tokens.create('widget:example', ['plugin:example'])
    const forWidget = (await (
      await t.call('GET', '/v1/profile', { token: widget.token })
    ).json()) as {
      profile: Record<string, unknown>
    }
    expect(forWidget.profile).not.toHaveProperty('exportFolders')
    expect(forWidget).not.toHaveProperty('exportFoldersInUse')

    const res = await t.call('PATCH', '/v1/profile', {
      token: t.admin,
      body: { exportFolders: [a] },
    })
    expect(await res.json()).toMatchObject({
      profile: { exportFolders: [a] },
      exportFoldersInUse: [a],
    })
    const cleared = await t.call('PATCH', '/v1/profile', {
      token: t.admin,
      body: { exportFolders: null },
    })
    // The test app has no home, so nothing is exported until folders are set.
    expect(await cleared.json()).toMatchObject({
      profile: { exportFolders: null },
      exportFoldersInUse: [],
    })
  })
})
