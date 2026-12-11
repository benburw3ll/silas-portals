// Plugins' one-way exports (ADR-0012): atomic writes into every export folder with a .bak, no
// rewrite when nothing changed, and a failing folder that doesn't stop the others. Synthetic content only.
import { OWN_FOLDER } from '@silas/sdk'
import type * as FsPromises from 'node:fs/promises'
import { mkdir, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startCore } from '../src/core.ts'
import { pluginFolder } from '../src/ops/plugins.ts'
import { ExportService } from '../src/plugins/exports.ts'
import { examplePlugin, silentLogger, testApp, testConfig } from './helpers.ts'

// A test can hold the next rename, as a reader holding the file for a moment does.
const fsHooks = vi.hoisted(() => ({ hold: null as (() => Promise<void>) | null }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof FsPromises>()
  return {
    ...real,
    rename: async (from: string, to: string) => {
      const hold = fsHooks.hold
      fsHooks.hold = null
      if (hold !== null) await hold()
      await real.rename(from, to)
    },
  }
})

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
  fsHooks.hold = null
  await rm(tmp, { recursive: true, force: true })
})

const service = (folders: string[]) =>
  new ExportService({ folders: () => folders, log: silentLogger() })
const text = (file: string) => readFile(file, 'utf8')

describe('export folders by default', () => {
  it('are none: the database is the only copy (ADR-0013)', async () => {
    const core = await startCore(testConfig(b), { stdout: false })
    try {
      expect(core.profile.exportFolders()).toEqual([])
    } finally {
      await core.stop('test')
    }
  })
})

describe('ExportService', () => {
  it('writes into every folder, under the plugin’s name, and skips unchanged files', async () => {
    const ex = service([a, b]).forPlugin('notes', 'Notes')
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
    expect((await readdir(join(a, 'Notes', 'log'))).sort()).toEqual(['notes.csv', 'notes.csv.bak'])
  })

  it('makes a name Windows refuses into a safe folder, the same for write, read and remove', async () => {
    const own = join(tmp, 'own')
    await mkdir(own)
    const ex = new ExportService({
      folders: () => [a],
      portalFolder: (id) => Promise.resolve(id === 'zorb' ? own : null),
      log: silentLogger(),
    }).forPlugin('zorb', 'Zorb: Notes?.')
    // Its own folder is reached too, beside the export folder.
    expect(await ex.write('one.csv', 'x')).toEqual([
      { folder: 0, status: 'written' },
      { folder: OWN_FOLDER, status: 'written' },
    ])
    expect(await readdir(a)).toEqual(['Zorb- Notes-'])
    expect(await text(join(a, 'Zorb- Notes-', 'one.csv'))).toBe('x')
    expect(new TextDecoder().decode((await ex.read('one.csv')) ?? undefined)).toBe('x')
    // remove() throws only for a path that isn't relative (the SDK's word): this one deletes.
    await ex.remove('one.csv')
    expect(await readdir(join(a, 'Zorb- Notes-'))).toEqual([])
    expect(await readdir(own)).toEqual([])
    // A reserved device name gets a folder of its own, never the device.
    const con = service([a]).forPlugin('con', 'CON')
    expect(await con.write('two.csv', 'y')).toEqual([{ folder: 0, status: 'written' }])
    expect(await text(join(a, 'CON-', 'two.csv'))).toBe('y')
  })

  it('reads from the first folder only', async () => {
    const ex = service([a, b]).forPlugin('notes', 'Notes')
    await ex.write('x.txt', 'hi')
    expect(new TextDecoder().decode((await ex.read('x.txt')) ?? undefined)).toBe('hi')
    expect(await ex.read('missing.txt')).toBeNull()
    expect(await service([]).forPlugin('notes', 'Notes').read('x.txt')).toBeNull()
  })

  it.each(['../x.txt', 'a/../../x.txt', 'C:\\x.txt', '/x.txt', '', 'a//b', 'con:x', 'a./b'])(
    'refuses the path %j',
    async (path) => {
      const ex = service([a]).forPlugin('notes', 'Notes')
      await expect(ex.write(path, 'hi')).rejects.toThrow(/Export path/)
    },
  )

  it('reports a missing folder and still writes the others', async () => {
    const gone = join(tmp, 'gone')
    const ex = service([gone, b]).forPlugin('notes', 'Notes')
    expect(await ex.write('x.txt', 'hi')).toEqual([
      { folder: 0, status: 'failed', error: 'missing' },
      { folder: 1, status: 'written' },
    ])
    await expect(stat(gone)).rejects.toThrow()
    expect(await text(join(b, 'Notes', 'x.txt'))).toBe('hi')
  })

  it('writes nothing anywhere with no folders', async () => {
    expect(await service([]).forPlugin('notes', 'Notes').write('x.txt', 'hi')).toEqual([])
  })

  it('lets the later of two writes of one file win, and reports neither as failed', async () => {
    const ex = service([a]).forPlugin('notes', 'Notes')
    let open: () => void = () => undefined
    const held = new Promise<void>((resolve) => {
      open = resolve
    })
    let entered: () => void = () => undefined
    const renaming = new Promise<void>((resolve) => {
      entered = resolve
    })
    fsHooks.hold = async () => {
      entered()
      await held
    }
    const first = ex.write('log.csv', 'one\n')
    await renaming
    // A second save while the first one's rename waits: it must not run beside it.
    const second = ex.write('log.csv', 'one\ntwo\n')
    await Promise.race([second, new Promise((resolve) => setTimeout(resolve, 200))])
    open()
    expect(await first).toEqual([{ folder: 0, status: 'written' }])
    expect(await second).toEqual([{ folder: 0, status: 'written' }])
    expect(await text(join(a, 'Notes', 'log.csv'))).toBe('one\ntwo\n')
    expect((await readdir(join(a, 'Notes'))).sort()).toEqual(['log.csv', 'log.csv.bak'])
  })

  it('leaves no temporary file behind when the rename fails', async () => {
    const ex = service([a]).forPlugin('notes', 'Notes')
    fsHooks.hold = () => Promise.reject(Object.assign(new Error('disk full'), { code: 'ENOSPC' }))
    expect(await ex.write('x.txt', 'hi')).toEqual([
      { folder: 0, status: 'failed', error: 'ENOSPC' },
    ])
    expect(await readdir(join(a, 'Notes'))).toEqual([])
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
    // Cleared means none: nothing is exported.
    expect(await cleared.json()).toMatchObject({
      profile: { exportFolders: null },
      exportFoldersInUse: [],
    })
  })
})

describe("a portal's own folder (ADR-0041)", () => {
  it('takes that portal’s copies straight in, and remove() deletes them everywhere', async () => {
    const own = join(tmp, 'own')
    await mkdir(own)
    const ex = new ExportService({
      folders: () => [a],
      portalFolder: (id) => Promise.resolve(id === 'shelf' ? own : null),
      log: silentLogger(),
    })
    const shelf = ex.forPlugin('shelf', 'Shelf')
    expect(await shelf.write('one.jpg', 'x')).toEqual([
      { folder: 0, status: 'written' },
      { folder: OWN_FOLDER, status: 'written' },
    ])
    expect(await text(join(own, 'one.jpg'))).toBe('x')
    expect(await text(join(a, 'Shelf', 'one.jpg'))).toBe('x')

    // Another portal writes nothing there.
    await ex.forPlugin('notes', 'Notes').write('two.csv', 'y')
    expect(await readdir(own)).toEqual(['one.jpg'])

    await shelf.remove('one.jpg')
    await shelf.remove('one.jpg')
    expect(await readdir(own)).toEqual([])
    await expect(stat(join(a, 'Shelf', 'one.jpg'))).rejects.toThrow()
  })

  it('is set, shown and cleared only by the owner’s command, outside the data home', async () => {
    const home = join(tmp, 'home')
    const own = join(tmp, 'own')
    await mkdir(own)
    const config = testConfig(home)
    // The command needs the home's database: a core makes it.
    await (await startCore(config, { stdout: false })).stop('test')
    const plugins = [examplePlugin]
    expect(await pluginFolder(config, 'example', undefined, plugins)).toBeNull()
    expect(await pluginFolder(config, 'example', own, plugins)).toBe(own)
    expect(await pluginFolder(config, 'example', undefined, plugins)).toBe(own)
    await expect(pluginFolder(config, 'example', 'relative', plugins)).rejects.toThrow(/full path/)
    await expect(pluginFolder(config, 'example', join(tmp, 'nope'), plugins)).rejects.toThrow(
      /isn't a folder/,
    )
    await expect(pluginFolder(config, 'example', home, plugins)).rejects.toThrow(/data home/)
    // A folder inside the home whose name starts with two dots is still inside it.
    const dotted = join(home, '..copies')
    await mkdir(dotted)
    await expect(pluginFolder(config, 'example', dotted, plugins)).rejects.toThrow(/data home/)
    await expect(pluginFolder(config, 'zorbulon', own, plugins)).rejects.toThrow(/No portal/)
    expect(await pluginFolder(config, 'example', '--clear', plugins)).toBeNull()
    expect(await pluginFolder(config, 'example', undefined, plugins)).toBeNull()
  })
})
