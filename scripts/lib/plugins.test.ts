import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { findPlugins, renderPluginsModule } from './plugins.ts'

describe('renderPluginsModule', () => {
  it('imports each plugin in order under a camelCase name', () => {
    const out = renderPluginsModule(['example', 'hue-lights'])
    expect(out).toContain(
      "import hueLightsPlugin from '../../../../plugins/hue-lights/server/index.ts'",
    )
    expect(out).toContain(
      'export const PLUGINS: readonly PluginDef[] = [examplePlugin, hueLightsPlugin]\n',
    )
  })

  it('renders an empty list', () => {
    expect(renderPluginsModule([])).toContain('export const PLUGINS: readonly PluginDef[] = []')
  })
})

describe('findPlugins', () => {
  it('lists folders that have a server entry, sorted', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-plugins-'))
    try {
      for (const id of ['weight', 'hue-lights']) {
        await mkdir(join(dir, id, 'server'), { recursive: true })
        await writeFile(join(dir, id, 'server', 'index.ts'), '')
      }
      await mkdir(join(dir, 'ui-only'))
      await writeFile(join(dir, 'README.md'), '')
      expect(await findPlugins(dir)).toEqual(['hue-lights', 'weight'])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('treats a missing folder as no plugins', async () => {
    expect(await findPlugins(join(tmpdir(), 'wb-no-such-folder'))).toEqual([])
  })
})
