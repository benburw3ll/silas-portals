// The findings' other doors (#505), with synthetic text and generated PNGs only: Telegram's
// "Clunky:" and /finding save a finding before any portal's claim or Silas, with no AI call and
// none of the words in the log; `cli findings export` writes one markdown file and the captures
// into a folder outside the data home and refuses one inside it (by path, case or junction); and
// core's blob folder is one no portal can have.
import { defineCommand, defineManifest, definePlugin, PLUGIN_ID, SDK_API_VERSION } from '@silas/sdk'
import { existsSync } from 'node:fs'
import {
  link as hardLink,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pino } from 'pino'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startCore } from '../src/core.ts'
import { openDatabase } from '../src/db/client.ts'
import { FindingsStore } from '../src/findings/store.ts'
import { CliError } from '../src/ops/database.ts'
import { exportFindings, formatFinding, listFindings } from '../src/ops/findings.ts'
import { resolvePaths } from '../src/paths.ts'
import { BlobService, CORE_BLOBS } from '../src/plugins/blobs.ts'
import { PluginRegistry, RESERVED_IDS } from '../src/plugins/registry.ts'
import { PluginCommands } from '../src/telegram/commands.ts'
import { TelegramDispatch } from '../src/telegram/dispatch.ts'
import { FakeTelegramClient } from '../src/telegram/fake-client.ts'
import { pngOf, silentLogger, testApp, testConfig } from './helpers.ts'

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'silas-findings-doors-'))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const manifest = (id: string) =>
  defineManifest({
    id,
    name: id,
    version: '0.1.0',
    description: 'test',
    apiVersion: SDK_API_VERSION,
  })

describe('Telegram (#505)', () => {
  it('saves "Clunky:" and /finding before any claim or Silas, with no AI and no words logged', async () => {
    // A portal that claims every plain message: a finding must never reach it.
    const greedy = definePlugin({
      manifest: manifest('greedy'),
      commands: [
        defineCommand({
          command: 'greedy',
          description: 'x',
          run: () => ({ text: 'Greedy ran.' }),
          claim: () => Promise.resolve(''),
        }),
      ],
    })
    const t = await testApp({ plugins: [greedy], respond: () => ({ text: 'Fine.' }) })
    const lines: string[] = []
    const client = new FakeTelegramClient()
    const dispatch = new TelegramDispatch({
      client,
      assistant: t.assistant,
      log: pino({ level: 'debug' }, { write: (s: string) => void lines.push(s) }),
      commands: new PluginCommands(t.host, silentLogger()),
      findings: t.findings,
    })
    const signal = new AbortController().signal
    const say = async (s: string) => {
      expect(dispatch.needsTurn(s), s).toBe(false)
      await dispatch.message(4242, s, signal)
      return client.sent.at(-1)?.text
    }

    expect(await say('Clunky: Example finding')).toBe('Saved as a finding.')
    expect(await say('/finding Example finding two')).toBe('Saved as a finding.')
    expect(await say('cLuNkY:Example finding three')).toBe('Saved as a finding.')
    expect(await say('CLUNKY:   ')).toContain('Usage: /finding')
    expect(await say('/finding')).toContain('Usage: /finding')
    expect(await say(`/finding ${'x'.repeat(2001)}`)).toBe('A finding is at most 2000 characters.')
    expect(t.findings.list().map((f) => [f.text, f.source, f.capture])).toEqual([
      ['Example finding three', 'telegram', null],
      ['Example finding two', 'telegram', null],
      ['Example finding', 'telegram', null],
    ])
    expect(t.fakeAi.requests).toEqual([])
    expect(lines.join('')).not.toContain('Example finding')

    // Anything else still goes to the portal's claim.
    await dispatch.message(4242, 'clunky without a colon', signal)
    expect(client.sent.at(-1)?.text).toBe('Greedy ran.')

    // A photo captioned as a finding: saved as words before anything is fetched or claimed.
    const sizes = [{ file_id: 'zorbulon-photo', width: 1, height: 1 }]
    await dispatch.photo(4242, { sizes, caption: 'Clunky: Example photo finding' }, signal)
    expect(client.sent.at(-1)?.text).toBe("Saved as a finding. The photo wasn't kept.")
    expect(client.calls.some((c) => c.method === 'getFile')).toBe(false)

    // A late one is saved at once, timed when it was sent.
    const sentAt = new Date('2030-01-01T06:00:00Z')
    await dispatch.message(4242, '/finding Example late finding', signal, 'text', undefined, {
      sentAt,
      ageMs: 3_600_000,
    })
    expect(t.findings.list().find((f) => f.text === 'Example late finding')?.createdAt).toBe(
      sentAt.toISOString(),
    )
    expect(t.fakeAi.requests).toEqual([])
  })
})

describe('cli findings (#505)', () => {
  /** A home core has started once, with two findings: one with a capture, one without. */
  async function homeWithFindings() {
    const home = join(root, 'home')
    const config = testConfig(home)
    const core = await startCore(config, { stdout: false })
    await core.stop('test done')
    const paths = resolvePaths(home)
    const png = pngOf(5, 4, 9)
    const db = openDatabase(paths.db)
    try {
      const store = new FindingsStore({
        db,
        blobs: new BlobService({ dir: paths.blobs, log: silentLogger() }).forCore(),
        log: silentLogger(),
        now: () => new Date('2030-01-02T10:00:00Z'),
      })
      await store.add({ text: 'Zorbulon orb\n# not a heading', source: 'hotkey', capture: png })
      await store.add({ text: 'Example Portal felt slow', source: 'telegram' })
    } finally {
      db.close()
    }
    return { config, home, png }
  }

  it('lists them, and exports one markdown file and the captures, deleting nothing', async () => {
    const { config, home, png } = await homeWithFindings()
    const { findings, timeZone } = await listFindings(config)
    expect(findings.map((f) => formatFinding(f, timeZone))).toEqual([
      expect.stringMatching(/^#2 {2}2030-01-02 \d\d:00 {2}telegram {2}Example Portal felt slow$/),
      expect.stringMatching(/^#1 .* hotkey {4}Zorbulon orb # not a heading \[capture\]$/),
    ])

    const out = join(root, 'Exports')
    const report = await exportFindings(config, out, new Date('2030-01-03T12:00:00Z'))
    expect(report).toMatchObject({ findings: 2, captures: 1, missing: 0 })
    expect((await readdir(out)).sort()).toEqual(['captures', 'findings-2030-01-03.md'])
    const md = await readFile(join(out, 'findings-2030-01-03.md'), 'utf8')
    expect(md).toContain('## #1 · ')
    expect(md).toContain('> Zorbulon orb\n> # not a heading')
    expect(md).toContain('![Capture of #1](captures/1.png)')
    expect(md).not.toContain('captures/2.png')
    expect((await readFile(join(out, 'captures', '1.png'))).equals(png)).toBe(true)
    // Nothing left the home: the findings and their capture are still there.
    expect((await listFindings(config)).findings).toHaveLength(2)
    expect(await readdir(join(home, 'blobs', CORE_BLOBS))).toHaveLength(1)
  })

  it('refuses a folder inside the data home, by path, case or junction', async () => {
    const { config, home } = await homeWithFindings()
    const inside = [home, join(home, 'exports'), join(root, 'elsewhere', '..', 'home', 'x')]
    if (process.platform === 'win32') inside.push(join(home.toUpperCase(), 'exports'))
    // A junction (a directory link elsewhere) outside the home that leads into it.
    const link = join(root, 'link')
    await symlink(home, link, 'junction')
    inside.push(link, join(link, 'deeper'))
    for (const folder of inside) {
      await expect(exportFindings(config, folder), folder).rejects.toThrow(CliError)
    }
    expect(existsSync(join(home, 'exports'))).toBe(false)
    expect(existsSync(join(home, 'deeper'))).toBe(false)

    // A captures folder that is a junction into the home is refused too.
    const out = join(root, 'out')
    await mkdir(out)
    await symlink(join(home, 'blobs'), join(out, 'captures'), 'junction')
    await expect(exportFindings(config, out)).rejects.toThrow(CliError)
    expect(await readdir(join(home, 'blobs'))).toEqual([CORE_BLOBS])

    // A network path can name the home's disk another way: refused before anything is read.
    if (process.platform === 'win32') {
      await expect(exportFindings(config, '\\\\localhost\\zorbulon\\x')).rejects.toThrow(
        /network or device path/,
      )
    }

    // A file already there that is a hard link to one in the home is replaced, not written through.
    const kept = join(home, 'zorbulon-note.txt')
    await writeFile(kept, 'Zorbulon note')
    const plain = join(root, 'plain')
    await mkdir(plain)
    await hardLink(kept, join(plain, 'findings-2030-01-03.md'))
    await exportFindings(config, plain, new Date('2030-01-03T12:00:00Z'))
    expect(await readFile(kept, 'utf8')).toBe('Zorbulon note')
    expect(await readFile(join(plain, 'findings-2030-01-03.md'), 'utf8')).toContain('# Findings')
  })
})

describe("core's blob folder (#505)", () => {
  it('is a reserved id, so no portal can have it, and backups still carry it', () => {
    // Backups carry only folders named like a portal id (backup/snapshot.ts listHomeBlobs).
    expect(PLUGIN_ID.test(CORE_BLOBS)).toBe(true)
    expect(RESERVED_IDS.has(CORE_BLOBS)).toBe(true)
    const core = definePlugin({ manifest: manifest(CORE_BLOBS) })
    expect(() => new PluginRegistry([core])).toThrow(/reserved/)
  })
})
