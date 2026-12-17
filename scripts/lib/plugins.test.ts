import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { findPlugins, findWidgets, renderPluginsModule, renderWidgetsModule } from './plugins.ts'

describe('renderWidgetsModule', () => {
  it('lazily imports each widget UI under its plugin id', () => {
    const out = renderWidgetsModule(['example', 'hue-lights'])
    expect(out).toContain(
      "  'hue-lights': () => import('../../../plugins/hue-lights/ui/index.tsx'),",
    )
    expect(out.indexOf("'example'")).toBeLessThan(out.indexOf("'hue-lights'"))
  })

  it("carries each widget's scene declaration (#388)", () => {
    const scene = {
      glyph: 'generic',
      glance: [{ id: 'line', label: 'At a glance', shape: 'line' }],
    }
    expect(renderWidgetsModule(['example'], { example: scene })).toContain(
      `  'example': ${JSON.stringify(scene)},`,
    )
  })

  it("carries each widget's sizes.wide, for the focus view's Expand (ADR-0069)", () => {
    const out = renderWidgetsModule(
      ['example', 'zorbulon'],
      {},
      {
        example: { width: 1000, height: 800 },
      },
    )
    expect(out).toContain("  'example': { width: 1000, height: 800 },")
    expect(out).not.toContain("'zorbulon': {")
  })
})

describe('findWidgets', () => {
  it('lists only plugins with ui/index.tsx', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-widgets-'))
    try {
      await mkdir(join(dir, 'weight', 'ui'), { recursive: true })
      await writeFile(join(dir, 'weight', 'ui', 'index.tsx'), '')
      await mkdir(join(dir, 'server-only', 'server'), { recursive: true })
      await writeFile(join(dir, 'server-only', 'server', 'index.ts'), '')
      expect(await findWidgets(dir)).toEqual(['weight'])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('renderPluginsModule', () => {
  it('imports each plugin in order under a camelCase name', () => {
    const out = renderPluginsModule(['example', 'hue-lights'], [])
    expect(out).toContain(
      "import hueLightsPlugin from '../../../../plugins/hue-lights/server/index.ts'",
    )
    expect(out).toContain(
      'export const PLUGINS: readonly PluginDef[] = [examplePlugin, hueLightsPlugin]\n',
    )
  })

  it('lists the plugins that have a widget', () => {
    expect(renderPluginsModule(['example', 'hue-lights'], ['hue-lights'])).toContain(
      "export const WIDGET_IDS: ReadonlySet<string> = new Set(['hue-lights'])\n",
    )
  })

  it('renders empty lists', () => {
    const out = renderPluginsModule([], [])
    expect(out).toContain('export const PLUGINS: readonly PluginDef[] = []')
    expect(out).toContain('export const WIDGET_IDS: ReadonlySet<string> = new Set([])')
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
