import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkFiles } from './check-plugins.ts'
import { fill, scaffoldPlugin } from './scaffold.ts'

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
    const ui = await readFile(join(dir, 'sleep-log', 'ui', 'index.tsx'), 'utf8')
    expect(ui).toContain('family="panel"')
    expect(ui).toContain('title="Sleep Log"')
  })

  it('refuses bad, reserved and taken ids', async () => {
    await expect(scaffoldPlugin(dir, { id: 'Sleep' })).rejects.toThrow(/not a plugin id/)
    await expect(scaffoldPlugin(dir, { id: 'legacy' })).rejects.toThrow(/reserved/)
    await scaffoldPlugin(dir, { id: 'sleep' })
    await expect(scaffoldPlugin(dir, { id: 'sleep' })).rejects.toThrow(/already exists/)
  })
})

describe('fill', () => {
  it('replaces known placeholders and leaves others', () => {
    expect(fill('__ID__.status for __NAME__ in __OTHER__', { ID: 'a', NAME: 'A' })).toBe(
      'a.status for A in __OTHER__',
    )
  })
})
