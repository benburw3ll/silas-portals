// A portal from `pnpm new:plugin` is one Silas can use (#200): scaffolded with every option into
// a temp folder (never plugins/), it passes the plugin checks, and a core that loads it offers
// its actions as Silas's tools and its command in /help, through the terminal chat (#199).
import { mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { PluginDef } from '@silas/sdk'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkDefinition, checkFiles } from '../../../scripts/lib/check-plugins.ts'
import { scaffoldPlugin } from '../../../scripts/lib/scaffold.ts'
import { TerminalChat } from '../src/telegram/terminal.ts'
import { tempHome, testConfig } from './helpers.ts'

let dir: string
let home: string
let cleanup: () => Promise<void>

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'wb-scaffold-core-'))
  // The plugin imports @silas/sdk, zod and drizzle-orm: core's own, found through this link.
  const modules = fileURLToPath(new URL('../node_modules', import.meta.url))
  await symlink(modules, join(dir, 'node_modules'), 'junction')
  ;({ home, cleanup } = await tempHome())
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
  await cleanup()
})

// Each test scaffolds, imports and starts a portal and a core: about a second alone, past the
// 5-second default when CI's runners share the PC with other builds (main and PRs, 2026-11-16).
describe('a scaffolded portal', { timeout: 30_000 }, () => {
  it("shows up in Silas's tools and in /help", async () => {
    await scaffoldPlugin(dir, { id: 'demo', command: true, alert: true, table: true })
    const plugin = join(dir, 'demo')
    expect([
      ...(await checkFiles(plugin, 'demo')),
      ...(await checkDefinition(plugin, 'demo')),
    ]).toEqual([])
    const mod = (await import(pathToFileURL(join(plugin, 'server', 'index.ts')).href)) as {
      default: PluginDef
    }

    const lines: string[] = []
    const chat = await TerminalChat.start(testConfig(home), {
      print: (l) => lines.push(l),
      core: { plugins: [mod.default] },
    })
    try {
      const said = async (line: string) => {
        const from = lines.length
        await chat.input(line)
        return lines.slice(from).join('\n')
      }
      const prompt = chat.core.assistant.prompt()
      expect(prompt.tools.map((t) => t.name)).toEqual(
        expect.arrayContaining(['demo_status', 'demo_add']),
      )
      expect(prompt.system).toContain('demo_status')

      expect(await said('/help')).toContain("/demo — Demo's status.")
      // The command answers from the table its migration made.
      expect(await said('/demo')).toContain('◂ Demo: Today: 0')
    } finally {
      await chat.stop()
    }
  })

  it('passes the checks as `pnpm new:plugin` writes it, with no table and no data catalog entry', async () => {
    await scaffoldPlugin(dir, { id: 'bare' })
    expect(await checkDefinition(join(dir, 'bare'), 'bare')).toEqual([])
  })

  it('keeps quotes, backslashes and ${ in its name and description as written', async () => {
    const name = `Pat's "odd" \\ \`log\` \${x}`
    const all = { command: true, alert: true, table: true, devOnly: true }
    await scaffoldPlugin(dir, { id: 'odd', name, description: `${name} here.`, ...all })
    const plugin = join(dir, 'odd')
    expect(await checkDefinition(plugin, 'odd')).toEqual([])
    const mod = (await import(pathToFileURL(join(plugin, 'server', 'index.ts')).href)) as {
      default: PluginDef
    }
    expect(mod.default.manifest).toMatchObject({ name, description: `${name} here.` })
    expect(mod.default.commands[0]?.description).toBe(`${name}'s status.`)
  })
})
