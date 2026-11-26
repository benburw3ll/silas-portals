import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkFiles, sizesPresenceProblems } from './check-plugins.ts'
import { fill, keepParts, scaffoldPlugin } from './scaffold.ts'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'wb-scaffold-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('scaffoldPlugin', () => {
  it('writes a plugin that passes the plugin checks, with every placeholder filled', async () => {
    const files = await scaffoldPlugin(dir, { id: 'sleep-log', family: 'panel' })
    expect(files).toEqual([
      'sleep-log/README.md',
      'sleep-log/contract.ts',
      'sleep-log/manifest.ts',
      'sleep-log/package.json',
      'sleep-log/server/index.ts',
      'sleep-log/test/server.test.ts',
      'sleep-log/test/tsconfig.json',
      'sleep-log/test/widget.test.tsx',
      'sleep-log/tsconfig.json',
      'sleep-log/ui/index.tsx',
      'sleep-log/ui/tsconfig.json',
    ])
    expect(await checkFiles(join(dir, 'sleep-log'), 'sleep-log')).toEqual([])
    for (const f of files) expect(await readFile(join(dir, f), 'utf8')).not.toMatch(/__[A-Z]+__/)

    const contract = await readFile(join(dir, 'sleep-log', 'contract.ts'), 'utf8')
    expect(contract).toContain("name: 'sleep-log.status'")
    // One named event besides the widget's (ADR-0026), which pnpm check asks every plugin for.
    expect(contract).toContain("topic: 'sleep-log.refreshed'")
    const ui = await readFile(join(dir, 'sleep-log', 'ui', 'index.tsx'), 'utf8')
    expect(ui).toContain('family="panel"')
    expect(ui).toContain('title={manifest.name}')
    const manifest = await readFile(join(dir, 'sleep-log', 'manifest.ts'), 'utf8')
    expect(manifest).toContain("name: 'Sleep Log'")
    // The scene field (#388), with the generic glyph and no views.
    expect(manifest).toContain("scene: { glyph: 'generic' },")
  })

  it('writes a manifest with its sizes, which the check passes unchanged (ADR-0069)', async () => {
    await scaffoldPlugin(dir, { id: 'sleep-log' })
    const text = await readFile(join(dir, 'sleep-log', 'manifest.ts'), 'utf8')
    // The SDK by its path, as a temp folder has no node_modules; the rest is as written.
    const sdk = new URL('../../packages/sdk/src/index.ts', import.meta.url).href
    const file = join(dir, 'sleep-log', 'manifest.loaded.ts')
    await writeFile(file, text.replace("from '@silas/sdk'", `from '${sdk}'`))
    const { manifest } = (await import(pathToFileURL(file).href)) as {
      manifest: { sizes?: unknown }
    }
    expect(manifest.sizes).toEqual({
      compact: { width: 340 },
      wide: { width: 656, height: 760 },
      tile: 1,
    })
    expect(sizesPresenceProblems({ manifest }, true)).toEqual([])
  })

  it('adds a command, an alert, a table with its migration, and dev-only, when asked', async () => {
    const now = new Date('2026-01-02T03:04:05.000Z')
    const all = { command: true, alert: true, table: true, devOnly: true, now }
    const files = await scaffoldPlugin(dir, { id: 'sleep-log', ...all })
    expect(files.filter((f) => !f.includes('/test/') && !f.includes('/ui/'))).toEqual([
      'sleep-log/README.md',
      'sleep-log/contract.ts',
      'sleep-log/drizzle.config.ts',
      'sleep-log/manifest.ts',
      'sleep-log/migrations/20260102030405_init/migration.sql',
      'sleep-log/migrations/20260102030405_init/snapshot.json',
      'sleep-log/package.json',
      'sleep-log/server/alerts.ts',
      'sleep-log/server/index.ts',
      'sleep-log/server/schema.ts',
      'sleep-log/tsconfig.json',
    ])
    expect(await checkFiles(join(dir, 'sleep-log'), 'sleep-log')).toEqual([])
    const read = (f: string) => readFile(join(dir, 'sleep-log', f), 'utf8')
    for (const f of files)
      expect(await read(f.slice('sleep-log/'.length))).not.toMatch(/__[A-Z]+__|\/\/#/)
    expect(await read('manifest.ts')).toContain('devOnly: true')
    expect(await read('server/index.ts')).toContain("command: 'sleep_log'")
    expect(await read('server/index.ts')).toContain('ctx.emit(added, { day, count:')
    expect(await read('migrations/20260102030405_init/migration.sql')).toContain(
      'CREATE TABLE `sleep_log_days`',
    )
    expect(JSON.parse(await read('package.json'))).toMatchObject({
      scripts: { 'db:generate': 'drizzle-kit generate' },
      dependencies: { 'drizzle-orm': 'catalog:' },
    })
    await expect(scaffoldPlugin(dir, { id: 'help', command: true })).rejects.toThrow(/core's own/)
  })

  it('refuses bad, reserved and taken ids', async () => {
    await expect(scaffoldPlugin(dir, { id: 'Sleep' })).rejects.toThrow(/not a plugin id/)
    await expect(scaffoldPlugin(dir, { id: 'legacy' })).rejects.toThrow(/reserved/)
    await scaffoldPlugin(dir, { id: 'sleep' })
    await expect(scaffoldPlugin(dir, { id: 'sleep' })).rejects.toThrow(/already exists/)
  })
})

describe('keepParts', () => {
  it('keeps a part when it is on, its opposite when it is off, and drops the markers', () => {
    const t = [
      'a',
      '//#if table',
      'b',
      '//#if !alert',
      'c',
      '//#end',
      '//#end',
      '//#if !table',
      'd',
      '//#end',
    ].join('\n')
    expect(keepParts(t, new Set(['table']))).toBe('a\nb\nc')
    expect(keepParts(t, new Set(['alert']))).toBe('a\nd')
    expect(() => keepParts('//#if nope\n//#end', new Set())).toThrow(/unknown template part/)
  })
})

describe('fill', () => {
  it('replaces known placeholders and leaves others', () => {
    expect(fill('__ID__.status for __NAME__ in __OTHER__', { ID: 'a', NAME: 'A' })).toBe(
      'a.status for A in __OTHER__',
    )
  })
})
