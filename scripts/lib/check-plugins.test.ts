import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { PORTAL_LOADED_TOOLS } from '../../apps/core/src/assistant/budget.ts'
import todoPlugin from '../../plugins/todo/server/index.ts'
import {
  checkActionProblems,
  checkDefinition,
  checkFiles,
  coreTablesNamed,
  createdNames,
  dataCatalogProblems,
  eventLabelProblems,
  everydayProblems,
  experimentalProblems,
  importsOf,
  internalUses,
  keepPhotoProblems,
  MIN_TOOL_DESCRIPTION_WORDS,
  namedEventPresenceProblems,
  placeholderDescription,
  labelProblems,
  liveTables,
  riskProblems,
  scenePresenceProblems,
  serviceProblems,
  sizesPresenceProblems,
  snapshotChainProblems,
  syncDbCalls,
  tabOfAcross,
  timelineNameProblems,
  timelineWrites,
  toolProblems,
} from './check-plugins.ts'

const plugins = fileURLToPath(new URL('../../plugins/', import.meta.url))

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'wb-check-plugin-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const write = async (file: string, content = '') => {
  await mkdir(join(dir, file, '..'), { recursive: true })
  await writeFile(join(dir, file), content)
}

/** A minimal plugin folder that passes the file checks. */
async function goodPlugin() {
  await write(
    'package.json',
    JSON.stringify({
      name: '@silas/plugin-notes',
      private: true,
      type: 'module',
      scripts: { typecheck: 'tsc' },
      dependencies: { '@silas/sdk': 'workspace:*' },
    }),
  )
  for (const f of [
    'tsconfig.json',
    'manifest.ts',
    'server/index.ts',
    'README.md',
    'test/a.test.ts',
  ]) {
    await write(f)
  }
  await write('contract.ts', "import { z } from 'zod'\nimport { defineAction } from '@silas/sdk'\n")
}

describe('checkFiles', () => {
  it('passes a complete plugin', async () => {
    await goodPlugin()
    expect(await checkFiles(dir, 'notes')).toEqual([])
  })

  it('names each missing file and package setting', async () => {
    await write('package.json', JSON.stringify({ name: 'notes' }))
    expect(await checkFiles(dir, 'notes')).toEqual([
      'tsconfig.json is missing',
      'manifest.ts is missing',
      'contract.ts is missing',
      'server/index.ts is missing',
      'README.md is missing',
      'package.json "name" must be "@silas/plugin-notes"',
      'package.json must be "private": true',
      'package.json must be "type": "module"',
      'package.json must depend on "@silas/sdk": "workspace:*"',
      'package.json needs a "typecheck" script',
      'test/ has no *.test.ts or *.test.tsx files',
    ])
  })

  it('keeps Node and server code out of the contract and the widget', async () => {
    await goodPlugin()
    await write(
      'contract.ts',
      "import { readFile } from 'node:fs/promises'\nimport x from './server/db.ts'\n",
    )
    await write(
      'ui/index.tsx',
      "import os from 'os'\nexport default function W() { return null }\n",
    )
    await write('ui/tsconfig.json')
    expect(await checkFiles(dir, 'notes')).toEqual([
      'contract.ts imports a Node module ("node:fs/promises"); it must run in a widget too',
      'contract.ts imports server code ("./server/db.ts"); it must run in a widget too',
      'ui/index.tsx imports a Node module ("os"); it must run in a widget too',
    ])
  })

  it('wants a default export and the React tsconfigs for a widget', async () => {
    await goodPlugin()
    await write('ui/index.tsx', 'export function W() { return null }\n')
    await write('test/w.test.tsx')
    expect(await checkFiles(dir, 'notes')).toEqual([
      'ui/tsconfig.json is missing',
      'test/tsconfig.json is missing',
      'ui/index.tsx must export the widget as its default',
    ])
  })

  it("refuses core's code, the Anthropic SDK and files outside plugins/, and passes the SDK and the UI kit", async () => {
    await goodPlugin()
    await write(
      'server/x.ts',
      [
        "import { reserve } from '../../../apps/core/src/ai/service.ts'",
        "import { db } from '@silas/core'",
        "import { App } from '@silas/app/src/main.tsx'",
        "import Anthropic from '@anthropic-ai/sdk'",
        "const sdk = await import('@anthropic-ai/claude-agent-sdk')",
        "import { definePlugin } from '@silas/sdk'",
        "import { Button } from '@silas/ui'",
        "import { helper } from './helper.ts'",
      ].join('\n'),
    )
    expect(await checkFiles(dir, 'notes')).toEqual([
      'server/x.ts imports "../../../apps/core/src/ai/service.ts", a file outside plugins/; a portal reaches core only through ctx and @silas/sdk',
      'server/x.ts imports "@silas/core", core\'s own code; a portal reaches core only through ctx and @silas/sdk',
      'server/x.ts imports "@silas/app/src/main.tsx", the app\'s own code; a portal reaches core only through ctx and @silas/sdk',
      'server/x.ts imports "@anthropic-ai/sdk", the Anthropic SDK; a portal reaches Claude only through ctx.ai, so every call is capped and counted',
      'server/x.ts imports "@anthropic-ai/claude-agent-sdk", the Anthropic SDK; a portal reaches Claude only through ctx.ai, so every call is capped and counted',
    ])
  })

  it('refuses a folder name that is not a plugin id', async () => {
    await goodPlugin()
    expect((await checkFiles(dir, 'My_Notes'))[0]).toMatch(/must be a plugin id/)
  })
})

describe('plugin tables', () => {
  it('finds what a migration creates or renames to', () => {
    const sql = [
      'CREATE TABLE `notes_items` (`id` integer PRIMARY KEY);',
      '--> statement-breakpoint',
      'CREATE UNIQUE INDEX IF NOT EXISTS "notes_items_day" ON `notes_items` (`day`);',
      'CREATE VIRTUAL TABLE notes_fts USING fts5(text);',
      'ALTER TABLE notes_items RENAME TO [notes_old];',
    ].join('\n')
    expect(createdNames(sql)).toEqual(['notes_items', 'notes_items_day', 'notes_fts', 'notes_old'])
  })

  it('lets plugins through only the one async door to the database', () => {
    const sync = [
      'ctx.db.select().from(notes).all()',
      'const row = ctx.db\n  .select()\n  .from(notes)\n  .where(eq(notes.id, id))\n  .get()',
      'tx.insert(notes).values({ id }).run()',
      'db.update(notes).set({ done }).where(eq(notes.id, id)).values()',
      'ctx.db.transaction((tx) => {})',
      'ctx.db.run(sql`DELETE FROM notes_items`)',
      "import { DatabaseSync } from 'node:sqlite'",
      "import { drizzle } from 'drizzle-orm/node-sqlite'",
      "const glob = 'photos/*.jpg'\nctx.db.select().from(notes).all() // */",
    ]
    for (const source of sync) expect(syncDbCalls(source), source).not.toEqual([])
    const fine = [
      'const rows = await ctx.db.select().from(notes).where(eq(notes.id, id))',
      'await ctx.db.batch([ctx.db.delete(notes), ctx.db.insert(notes).values(rows)])',
      'for (const v of byDay.values()) total += v',
      'for (const { s } of this.#sessions.values()) s.end()',
      'onClick={() => item.run()}',
      'const value = cache.get()',
      '// no ctx.db.select().all() here, and no ctx.db.transaction(...)',
    ]
    for (const source of fine) expect(syncDbCalls(source), source).toEqual([])
  })

  it('catches the database and its queries held under another name', async () => {
    const held = [
      'const q = ctx.db.select().from(notes)\nconst rows = q.all()',
      'const d = ctx.db\nd.run(sql`DELETE FROM notes_items`)',
      'const { db: d } = ctx\nawait d.transaction(async () => {})',
      'function wipe(store: PluginDb) {\n  return store.all(sql`SELECT 1`)\n}',
    ]
    for (const source of held) expect(syncDbCalls(source), source).not.toEqual([])
    // An awaited query is its rows: their .values() is an array's.
    expect(syncDbCalls('const rows = await ctx.db.select().from(notes)\nrows.values()')).toEqual([])
    expect(
      syncDbCalls('const q = ctx.db\n  .select()\n  .from(notes)\nconst out = q.get()'),
    ).toEqual(['.get()'])
    // Outside test/, a bare .all() or .run() is refused whatever holds it; tests keep theirs.
    await goodPlugin()
    const bare = 'export const rows = (await queryOf(ctx)).all()\nhelper.run()\n'
    await write('server/x.ts', bare)
    await write('test/b.test.ts', `${bare}await timers[0]?.run()\n`)
    expect(await checkFiles(dir, 'notes')).toEqual([
      'server/x.ts uses .all(), .run(); await ctx.db queries, and send writes that must land together with ctx.db.batch',
    ])
  })

  it("takes ids from the SDK's uuidv7, never node's randomUUIDv7", async () => {
    await goodPlugin()
    const node =
      "import { randomUUIDv7 } from 'node:crypto'\nexport const id = () => randomUUIDv7()\n"
    await write('server/ids.ts', node)
    await write('test/ids.test.ts', node)
    await write(
      'server/fine.ts',
      "import { uuidv7 } from '@silas/sdk'\nexport const id = uuidv7()\n",
    )
    expect(await checkFiles(dir, 'notes')).toEqual([
      "server/ids.ts uses node's randomUUIDv7; take ids from uuidv7 in '@silas/sdk', which keeps ids made in one millisecond in order",
    ])
  })

  it("keeps plugins off core's settings and AI ledger, where the caps live", () => {
    expect(coreTablesNamed("db.run(sql`insert into settings values ('ai', 'caps')`)")).toEqual([
      'settings',
    ])
    expect(coreTablesNamed('DELETE FROM "ai_usage";')).toEqual(['ai_usage'])
    expect(coreTablesNamed("sqliteTable('settings', {})")).toEqual(['settings'])
    expect(coreTablesNamed('SELECT * FROM notes_settings; // the hub settings page')).toEqual([])
  })

  it("refuses a table or index without the plugin's prefix", async () => {
    await goodPlugin()
    await write('migrations/0001_init/migration.sql', 'CREATE TABLE `notes_a` (`id` integer);')
    expect(await checkFiles(dir, 'notes')).toEqual([])
    await write(
      'migrations/0002_more/migration.sql',
      'CREATE TABLE `items` (`id` integer);\nCREATE INDEX `notes` ON `items` (`id`);',
    )
    expect(await checkFiles(dir, 'notes')).toEqual([
      'migrations/0002_more/migration.sql creates "items"; this plugin\'s tables and indexes start with "notes_"',
      'migrations/0002_more/migration.sql creates "notes"; this plugin\'s tables and indexes start with "notes_"',
    ])
  })
})

describe('snapshotChainProblems', () => {
  const snapshot = (name: string, id: string, prev: string) =>
    write(`${name}/snapshot.json`, JSON.stringify({ id, prevIds: [prev] }))

  it('refuses two migrations forked from the same snapshot, and passes the re-chained one', async () => {
    await snapshot('0001_init', 'a', '0')
    await snapshot('0002_one', 'b', 'a')
    await snapshot('0003_two', 'c', 'a')
    expect(await snapshotChainProblems(dir)).toEqual([
      "0003_two/snapshot.json doesn't follow 0002_one: its prevIds lack b. Regenerate it on top of that snapshot; never edit a merged migration.sql",
    ])
    await snapshot('0003_two', 'c', 'b')
    expect(await snapshotChainProblems(dir)).toEqual([])
  })
})

describe('internalUses', () => {
  it('refuses a uses name that is an internal action or its alias, and passes the rest', () => {
    const action = (name: string, internal: boolean, aliases: string[] = []) => ({
      contract: { name, internal, aliases },
    })
    const defs = [
      {
        manifest: { id: 'zorb' },
        actions: [action('zorb.feed', true, ['zorb.eat']), action('zorb.look', false)],
      },
      { manifest: { id: 'blip', uses: ['zorb.feed', 'zorb.eat', 'zorb.look'] }, actions: [] },
    ]
    expect(internalUses(defs).map((p) => [p.plugin, p.problem, p.fatal])).toEqual([
      ['blip', '"uses" names "zorb.feed", which only core may call (internal)', true],
      ['blip', '"uses" names "zorb.eat", which only core may call (internal)', true],
    ])
  })
})

describe('tabOfAcross (ADR-0068 decision 7)', () => {
  it('refuses a tabOf naming an unknown portal, itself or a tab, and passes one under a portal', () => {
    const defs = [
      { manifest: { id: 'zorb' } },
      { manifest: { id: 'blip', tabOf: 'zorb' } },
      { manifest: { id: 'quax', tabOf: 'nowhere' } },
      { manifest: { id: 'flim', tabOf: 'flim' } },
      { manifest: { id: 'grue', tabOf: 'blip' } },
    ]
    expect(tabOfAcross(defs).map((p) => [p.plugin, p.problem, p.fatal])).toEqual([
      ['quax', '"tabOf" names "nowhere", which no plugin is', true],
      ['flim', '"tabOf" names the portal itself', true],
      ['grue', '"tabOf" names "blip", which is a tab itself', true],
    ])
  })

  it("passes the repo's own: Red Light sits under the lights portal", async () => {
    const { default: redLight } = await import('../../plugins/red-light/server/index.ts')
    const { default: hue } = await import('../../plugins/hue/server/index.ts')
    expect(redLight.manifest.tabOf).toBe('hue')
    expect(tabOfAcross([hue, redLight])).toEqual([])
  })
})

describe('importsOf', () => {
  it('finds static, side-effect and dynamic imports', () => {
    expect(
      importsOf(
        "import a from 'a'\nimport 'b.css'\nexport { c } from \"c\"\nconst d = await import('d')",
      ),
    ).toEqual(['a', 'b.css', 'c', 'd'])
  })
})

describe('checkDefinition', () => {
  it('passes the real plugins', async () => {
    for (const id of ['example', 'weight']) {
      expect(await checkDefinition(join(plugins, id), id)).toEqual([])
    }
  })

  it('catches a manifest id that differs from the folder, and a server that fails to load', async () => {
    expect(await checkDefinition(join(plugins, 'weight'), 'weight-2')).toEqual([
      'the manifest\'s id is "weight", but the folder is "weight-2"',
    ])
    await write('server/index.ts', 'throw new Error("boom")')
    expect(await checkDefinition(dir, 'notes')).toEqual(["server/index.ts doesn't load: boom"])
  })
})

describe('labelProblems (#1117)', () => {
  const act = (name: string, more: object) => ({
    contract: { name, description: 'An invented action.', tool: true, ...more },
  })
  it('wants a label on a tool that changes something, and on nothing else', () => {
    expect(labelProblems({ actions: [act('zorbulon.set', { mutates: true })] })).toEqual([
      'action "zorbulon.set": a tool that changes something needs a label, the few words a waiting list names it by ("Tick a food"), never its name (#1117)',
    ])
    expect(
      labelProblems({ actions: [act('zorbulon.set', { mutates: true, label: 'zorbulon.set' })] }),
    ).toHaveLength(1)
    expect(
      labelProblems({
        actions: [
          act('zorbulon.set', { mutates: true, label: 'Set the glow' }),
          act('zorbulon.read', { mutates: false }),
          act('zorbulon.widget', { mutates: true, tool: false }),
        ],
      }),
    ).toEqual([])
  })
})

describe('checkActionProblems (ADR-0088)', () => {
  const check = (more: object) => ({
    actions: [
      {
        contract: {
          name: 'zorbulon.isLit',
          description: 'An invented check.',
          tool: false,
          check: true,
          label: 'The lamp',
          output: z.object({ lit: z.boolean(), level: z.number().nullable() }),
          ...more,
        },
      },
    ],
  })
  it('refuses a check that changes something, answers a string or has no label', () => {
    expect(checkActionProblems(check({}))).toEqual([])
    expect(checkActionProblems(check({ mutates: true }))).toEqual([
      'action "zorbulon.isLit" is a check: it must not change anything (ADR-0088)',
    ])
    expect(checkActionProblems(check({ output: z.object({ note: z.string() }) }))).toEqual([
      'action "zorbulon.isLit" is a check: its output\'s "note" must be a boolean, a number or an enum (ADR-0088)',
    ])
    expect(checkActionProblems(check({ label: undefined }))).toHaveLength(1)
    // An action that is no check is never looked at.
    expect(checkActionProblems(check({ check: false, mutates: true, label: undefined }))).toEqual(
      [],
    )
  })
})

describe('eventLabelProblems (#1351)', () => {
  const ev = (label: unknown) => ({ events: [{ topic: 'zorbulon.rang', label }] })
  it('refuses a label over 80 characters or ending in a full stop, and takes none at all', () => {
    expect(eventLabelProblems(ev('a'.repeat(81)))).toEqual([
      'event "zorbulon.rang": its label is 81 characters, over 80 (#1351)',
    ])
    expect(eventLabelProblems(ev('the synthetic bell rings.'))).toEqual([
      'event "zorbulon.rang": its label reads after "When", so it ends with no full stop (#1351)',
    ])
    expect(eventLabelProblems(ev(' '))).toHaveLength(1)
    expect(eventLabelProblems(ev('the synthetic bell rings'))).toEqual([])
    expect(eventLabelProblems(ev('a'.repeat(80)))).toEqual([])
    expect(eventLabelProblems({ events: [{ topic: 'zorbulon.rang' }] })).toEqual([])
  })
})

describe('riskProblems (#515)', () => {
  const act = (name: string, risk?: string) => ({
    contract: { name, description: 'An invented action.', tool: true, ...(risk && { risk }) },
  })
  it("refuses an action named like a deletion without risk: 'delete', in any case", () => {
    expect(riskProblems({ actions: [act('zorbulon.deleteX')] })).toEqual([
      `action "zorbulon.deleteX": its name says it deletes, so it needs risk: 'delete' (#515)`,
    ])
    for (const name of [
      'zorbulon.Purge',
      'zorbulon.wipeAll',
      'zorbulon.dropThing',
      'zorbulon.ERASE',
      'zorbulon.habitDelete',
      'zorbulon.note_purge',
      'zorbulon.unpairRemote',
    ]) {
      expect(riskProblems({ actions: [act(name)] })).toHaveLength(1)
    }
    expect(riskProblems({ actions: [act('zorbulon.deleteX', 'delete')] })).toEqual([])
    expect(riskProblems({ actions: [act('zorbulon.glow')] })).toEqual([])
    expect(riskProblems({ actions: [act('zorbulon.glow', 'maybe')] })).toHaveLength(1)
  })
})

describe('keepPhotoProblems', () => {
  it('takes a keepPhoto only in a portal on PHOTO_KEEPERS (ADR-0041)', () => {
    const keepPhoto = () => Promise.resolve()
    expect(keepPhotoProblems({ manifest: { id: 'photos' }, keepPhoto })).toEqual([])
    expect(keepPhotoProblems({ manifest: { id: 'zorbulon' }, keepPhoto: null })).toEqual([])
    expect(keepPhotoProblems({ manifest: { id: 'zorbulon' }, keepPhoto })).toEqual([
      expect.stringMatching(/^definePlugin\(\) has a `keepPhoto`, but "zorbulon"/),
    ])
  })
})

describe('everydayProblems (ADR-0085, #1176)', () => {
  const act = (i: number, everyday: boolean) => ({
    contract: {
      name: `zorbulon.dial${String(i)}`,
      description: 'An invented dial.',
      tool: true,
      everyday,
    },
  })
  const marking = (count: number) => ({
    actions: Array.from({ length: PORTAL_LOADED_TOOLS + 5 }, (_, i) => act(i, i < count)),
  })
  const refused: unknown = expect.stringMatching(
    /^21 actions are marked everyday, past the limit of 20 \(PORTAL_LOADED_TOOLS, ADR-0085\)/,
  )

  it('pnpm check refuses a synthetic portal that marks more everyday tools than the limit', async () => {
    expect(PORTAL_LOADED_TOOLS).toBe(20)
    expect(everydayProblems(marking(PORTAL_LOADED_TOOLS + 1), PORTAL_LOADED_TOOLS)).toEqual([
      refused,
    ])
    expect(everydayProblems(marking(PORTAL_LOADED_TOOLS), PORTAL_LOADED_TOOLS)).toEqual([])
    expect(everydayProblems(marking(0), PORTAL_LOADED_TOOLS)).toEqual([])
    // The definition check runs it with core's limit, on a fixture portal's server entry.
    const actions = Array.from(
      { length: PORTAL_LOADED_TOOLS + 1 },
      (_, i) =>
        `{ contract: { name: 'zorbulon.dial${String(i)}', description: 'An invented dial.', tool: true, everyday: true } }`,
    )
    await write(
      'server/index.ts',
      `export default { manifest: { id: 'zorbulon' }, status: () => ({ state: 'ready' }), actions: [${actions.join(', ')}] }`,
    )
    expect(await checkDefinition(dir, 'zorbulon')).toContainEqual(refused)
    // To-do marks exactly the limit.
    expect(everydayProblems(todoPlugin, PORTAL_LOADED_TOOLS)).toEqual([])
  })
})

describe('serviceProblems', () => {
  const service = { start: () => ({ stop: () => undefined }) }
  const refused: unknown = expect.stringMatching(
    /^definePlugin\(\) has a `service`, but "zorbulon" is not on SERVICE_PORTALS/,
  )

  it('takes a service only in a portal on SERVICE_PORTALS (ADR-0034)', () => {
    expect(serviceProblems({ manifest: { id: 'echo' }, service })).toEqual([])
    expect(serviceProblems({ manifest: { id: 'zorbulon' } })).toEqual([])
    expect(serviceProblems({ manifest: { id: 'zorbulon' }, service: null })).toEqual([])
    expect(serviceProblems({ manifest: { id: 'zorbulon' }, service })).toEqual([refused])
  })

  it('refuses a fixture portal whose definition has a service', async () => {
    await write(
      'server/index.ts',
      "export default { manifest: { id: 'zorbulon' }, status: () => ({ state: 'ready' }), service: { start: () => ({ stop: () => undefined }) } }",
    )
    expect(await checkDefinition(dir, 'zorbulon')).toContainEqual(refused)
  })
})

describe('toolProblems', () => {
  const tool = (
    description: string,
    properties: Record<string, { description?: string }> = {},
  ) => ({
    name: 'notes.list',
    description,
    input: { properties },
  })

  it("refuses the scaffold's placeholder, a description too short to choose by, and undescribed fields", () => {
    const good = 'The saved notes, newest first. Call it when the owner asks what they noted.'
    expect(toolProblems('Notes', [tool(good, { limit: { description: 'How many' } })])).toEqual([])
    expect(toolProblems('Notes', [tool(placeholderDescription('Notes'))])).toEqual([
      `tool notes.list: its description is the scaffold's placeholder ("The current state of Notes."); say what it returns or changes, and when Silas should use it`,
    ])
    expect(MIN_TOOL_DESCRIPTION_WORDS).toBe(8)
    expect(toolProblems('Notes', [tool('The saved notes, newest first, then older.')])).toEqual([
      expect.stringMatching(/^tool notes\.list: its description has 7 words .+ at least 8 /),
    ])
    expect(toolProblems('Notes', [tool(good, { limit: {}, text: { description: ' ' } })])).toEqual([
      'tool notes.list: input field "limit" has no .describe(); Silas reads it to fill the field in',
      'tool notes.list: input field "text" has no .describe(); Silas reads it to fill the field in',
    ])
  })
})

describe('namedEventPresenceProblems', () => {
  const def = (topics: string[], noNamedEvents?: string) => ({
    manifest: { id: 'notes', ...(noNamedEvents === undefined ? {} : { noNamedEvents }) },
    events: topics.map((topic) => ({ topic })),
  })

  it('asks for a named event besides <id>.updated, or one sentence on why there is none', () => {
    expect(namedEventPresenceProblems(def(['notes.updated', 'notes.added']))).toEqual([])
    expect(namedEventPresenceProblems(def(['notes.updated']))).toEqual([
      expect.stringMatching(/^it declares no named event \(ADR-0026\)/),
    ])
    expect(
      namedEventPresenceProblems(def(['notes.updated'], 'Nothing happens here to wait for.')),
    ).toEqual([])
    expect(namedEventPresenceProblems(def(['notes.updated'], 'no'))).toHaveLength(1)
    expect(namedEventPresenceProblems(def(['notes.added'], 'None.'))).toEqual([
      `the manifest's "noNamedEvents" says it has none, but it declares named events`,
    ])
  })
})

describe('scenePresenceProblems', () => {
  const hook = () => null
  const def = (scene: unknown, glance?: unknown) => ({
    manifest: { id: 'zorbulon', scene },
    ...(glance === undefined ? {} : { glance }),
  })

  it('passes no field, a glyph alone, and declared views with their hook', () => {
    expect(scenePresenceProblems(def(undefined))).toEqual([])
    expect(scenePresenceProblems(def({ glyph: 'generic' }))).toEqual([])
    const views = [
      { id: 'today', label: 'Today', shape: 'line' },
      { id: 'latest', label: 'Latest still', shape: 'still' },
    ]
    expect(scenePresenceProblems(def({ glyph: 'door', glance: views }, hook))).toEqual([])
  })

  it('takes a card with no hook, since its page draws it (ADR-0032)', () => {
    const card = [{ id: 'rooms', label: 'Room switches', shape: 'card' }]
    expect(scenePresenceProblems(def({ glyph: 'lamp', glance: card }))).toEqual([])
  })

  it('refuses an unknown glyph or shape, a video shape, a duplicate id and a missing hook', () => {
    expect(scenePresenceProblems(def({ glyph: 'spaceship' }))).toEqual([
      expect.stringMatching(/^"scene.glyph" is "spaceship"/),
    ])
    const views = [
      { id: 'clip', label: 'Clip', shape: 'video' },
      { id: 'clip', label: 'Again', shape: 'graph' },
    ]
    expect(scenePresenceProblems(def({ glyph: 'door', glance: views }))).toEqual([
      expect.stringMatching(/view "clip" has the shape "video"/),
      '"scene.glance" has the view id "clip" twice',
      expect.stringMatching(/declares views, but definePlugin\(\) has no `glance` hook/),
    ])
    expect(scenePresenceProblems(def({ glyph: 'door' }, hook))).toEqual([
      expect.stringMatching(/has a `glance` hook, but .* declares no view/),
    ])
    // A view's own empty line is one line of up to 80 characters (#838).
    const empty = (line: unknown) => [{ id: 'week', label: 'Week', shape: 'graph', empty: line }]
    expect(
      scenePresenceProblems(def({ glyph: 'door', glance: empty('Log a zorb') }, hook)),
    ).toEqual([])
    expect(
      scenePresenceProblems(def({ glyph: 'door', glance: empty('Two\nlines') }, hook)),
    ).toEqual([expect.stringMatching(/view "week" has an empty line that isn't one line/)])
  })
})

describe('sizesPresenceProblems (ADR-0069)', () => {
  const sizes = { compact: { width: 360 }, wide: { width: 656, height: 760 }, tile: 1 }
  const def = (more: object = {}) => ({ manifest: { id: 'zorbulon', ...more } })
  const missing: unknown = expect.stringMatching(
    /^it has a body \(ui\/index\.tsx\), but the manifest has no "sizes" \(ADR-0069\): add sizes: \{ compact: \{ width \}, wide: \{ width, height \}, tile \}/,
  )
  const body = (sized: boolean) =>
    Promise.all([
      write('ui/index.tsx', 'export default function W() { return null }\n'),
      write(
        'server/index.ts',
        `export default { manifest: { id: 'zorbulon'${sized ? `, sizes: ${JSON.stringify(sizes)}` : ''} }, status: () => ({ state: 'ready' }) }`,
      ),
    ])

  it('passes a body with its sizes, and a portal with no body', () => {
    expect(sizesPresenceProblems(def({ sizes }), true)).toEqual([])
    expect(sizesPresenceProblems(def(), false)).toEqual([])
  })

  it('refuses a body with no sizes, naming the field and its parts, and sizes out of bounds', () => {
    expect(sizesPresenceProblems(def(), true)).toEqual([missing])
    expect(sizesPresenceProblems(def({ sizes: { ...sizes, tile: 3 } }), true)).toEqual([
      'sizes.tile must be 1 or 2',
    ])
  })

  it('fails a fixture portal with a widget and no sizes', async () => {
    await body(false)
    expect(await checkDefinition(dir, 'zorbulon')).toContainEqual(missing)
  })

  it('passes the same fixture once it declares its sizes', async () => {
    await body(true)
    const problems = await checkDefinition(dir, 'zorbulon')
    expect(problems.filter((p) => p.includes('sizes'))).toEqual([])
  })
})

describe('experimentalProblems', () => {
  it('takes one sentence of at most 300 characters, when there is one', () => {
    expect(experimentalProblems(undefined)).toEqual([])
    expect(experimentalProblems('Uses an unofficial API that can break without notice.')).toEqual(
      [],
    )
    expect(experimentalProblems('')).toHaveLength(1)
    expect(experimentalProblems(`${'x'.repeat(300)}.`)).toHaveLength(1)
  })
})

describe('the data catalog (#106)', () => {
  const entry = (name: string, readBy: string[] = [], more: object = {}) => ({
    name,
    kind: 'table',
    about: 'Synthetic rows',
    granularity: 'moment',
    class: 'general',
    readBy,
    ...more,
  })
  const tool = (name: string, isTool = true) => ({
    contract: { name, description: 'A synthetic action.', tool: isTool },
  })
  /** A fixture portal whose migrations leave zorbulon_moods and zorbulon_rooms. */
  const fixture = async (data: object[], actions: object[]) => {
    await write(
      'migrations/0001_init/migration.sql',
      'CREATE TABLE `zorbulon_moods` (`id` text);\nCREATE TABLE `zorbulon_old` (`id` text);',
    )
    await write(
      'migrations/0002_more/migration.sql',
      'CREATE TABLE `zorbulon_rooms` (`id` text);\nDROP TABLE `zorbulon_old`;',
    )
    const def = {
      manifest: { id: 'zorbulon', name: 'Zorbulon', apiVersion: 1, master: { knows: { data } } },
      actions,
      ...Object.fromEntries(
        ['events', 'jobs', 'commands', 'alerts', 'listeners', 'automations'].map((k) => [k, []]),
      ),
    }
    await write(
      'server/index.ts',
      `export default { ...${JSON.stringify(def)}, status: () => ({ state: 'ready' }) }`,
    )
    return checkDefinition(dir, 'zorbulon')
  }

  it('follows the migrations to the tables they leave: creates, drops and renames', () => {
    expect(
      liveTables([
        'CREATE TABLE `notes_a` (`id` integer);\nCREATE TABLE IF NOT EXISTS "notes_b" (id);',
        'CREATE TABLE `__new_notes_a` (`id` text);\n--> statement-breakpoint\nDROP TABLE `notes_a`;\nALTER TABLE `__new_notes_a` RENAME TO `notes_a`;',
        'DROP TABLE IF EXISTS notes_b;\nCREATE VIRTUAL TABLE notes_fts USING fts5(text);\nALTER TABLE notes_a RENAME COLUMN x TO y;',
      ]),
    ).toEqual(['notes_a', 'notes_fts'])
  })

  it('reads no table from a statement in a SQL comment', () => {
    expect(
      liveTables([
        '-- CREATE TABLE `notes_old` (`id` integer);\nCREATE TABLE `notes_a` (`id` integer); -- DROP TABLE notes_a;',
        '/* CREATE TABLE notes_draft (id);\n   ALTER TABLE notes_a RENAME TO notes_b; */\nCREATE TABLE notes_c (id);',
      ]),
    ).toEqual(['notes_a', 'notes_c'])
  })

  it('refuses a fixture portal with a table or a tool no entry names, and an entry for no table', async () => {
    const problems = await fixture(
      [entry('zorbulon_moods', ['zorbulon.moods']), entry('zorbulon_gone')],
      [tool('zorbulon.moods'), tool('zorbulon.rooms'), tool('zorbulon.hidden', false)],
    )
    const ours = problems.filter((p) => p.includes('data catalog'))
    expect(ours).toEqual([
      `zorbulon: table "zorbulon_rooms" has no data catalog entry; add one with kind 'table', its class and the actions that read it to the master's knows.data (#106)`,
      'zorbulon: the data catalog entry "zorbulon_gone" names no table its migrations leave; fix the name or remove the entry (#106)',
      `zorbulon: tool "zorbulon.rooms" is in no data catalog entry's readBy; add it to the entries whose data its result carries (#106)`,
    ])
  })

  it('passes the same fixture once every table and tool has its entry', async () => {
    const problems = await fixture(
      [entry('zorbulon_moods', ['zorbulon.moods']), entry('zorbulon_rooms', ['zorbulon.rooms'])],
      [tool('zorbulon.moods'), tool('zorbulon.rooms')],
    )
    expect(problems.filter((p) => p.includes('data catalog'))).toEqual([])
    expect(
      dataCatalogProblems({ manifest: { id: 'zorbulon' }, actions: [tool('zorbulon.a')] }, []),
    ).toHaveLength(1)
  })

  it("reports the master's own refusals of an entry, such as a secret one", async () => {
    const problems = await fixture(
      [entry('zorbulon_moods', [], { class: 'secret' }), entry('zorbulon_rooms')],
      [],
    )
    expect(problems).toContainEqual(
      expect.stringMatching(/master "knows\.data" entry "zorbulon_moods" is secret/),
    )
  })
})

describe('the timeline (#105, ADR-0086)', () => {
  const entry = (name: string, kind: 'metric' | 'event') => ({
    name,
    kind,
    about: 'Synthetic numbers',
    unit: 'count',
    granularity: kind === 'metric' ? 'day' : 'moment',
    class: 'general',
    readBy: [],
  })
  /** Server code that writes a day through a writer and one metric straight to ctx.timeline. */
  const days = [
    'export const writeDay = (ctx, day) =>',
    '  ctx.timeline.rewriteDay(day, (w) => {',
    "    w.metric('hums', 1)",
    "    w.event('hummed', { at: day })",
    '  })',
    "export const one = (ctx) => ctx.timeline.metric('buzzes', '2030-01-01', 1)",
    "// ctx.timeline.metric('commented', '2030-01-01', 1)",
  ].join('\n')
  /** A fixture portal with these entries and server/days.ts, with the backfill hook or without. */
  const fixture = async (data: object[], hook: boolean, server = days) => {
    const def = {
      manifest: { id: 'zorbulon', name: 'Zorbulon', apiVersion: 1, master: { knows: { data } } },
      ...Object.fromEntries(
        ['actions', 'events', 'jobs', 'commands', 'alerts', 'listeners', 'automations'].map((k) => [
          k,
          [],
        ]),
      ),
    }
    const timeline = hook ? ', timeline: { backfill: async () => {} }' : ''
    await write(
      'server/index.ts',
      `export default { ...${JSON.stringify(def)}, status: () => ({ state: 'ready' })${timeline} }`,
    )
    await write('server/days.ts', server)
    return (await checkDefinition(dir, 'zorbulon')).filter((p) => p.includes('#105'))
  }

  it('finds the string-literal writes on a timeline or a day writer, and nothing else', () => {
    const more = [
      "const s = schema.metric('other')",
      "function typed(d: TimelineDayWriter) { d.event('typed', { at }) }",
      'ctx.timeline.metric(`computed${String(n)}`, day, 1)',
    ]
    expect(timelineWrites([days, ...more].join('\n'))).toEqual([
      { kind: 'metric', name: 'hums' },
      { kind: 'event', name: 'hummed' },
      { kind: 'metric', name: 'buzzes' },
      { kind: 'event', name: 'typed' },
    ])
  })

  it('refuses a write with no entry of its kind, and entries without the hook', async () => {
    expect(
      await fixture([entry('zorbulon.hums', 'metric'), entry('zorbulon.hummed', 'metric')], false),
    ).toEqual([
      `zorbulon: server/days.ts writes the timeline event "hummed", which has no data catalog entry "zorbulon.hummed" of kind 'event'; declare it in the master's knows.data, with its unit (#105)`,
      `zorbulon: server/days.ts writes the timeline metric "buzzes", which has no data catalog entry "zorbulon.buzzes" of kind 'metric'; declare it in the master's knows.data, with its unit (#105)`,
      'zorbulon: its data catalog declares timeline metrics or events, but it gives no timeline.backfill; add definePlugin({ timeline: { backfill } }), which rewrites each day from its own tables (#105, ADR-0086)',
    ])
    expect(
      timelineNameProblems({ manifest: { id: 'zorbulon' } }, [
        { kind: 'metric', name: 'zorbulon.hums', file: 'server/a.ts' },
      ]),
    ).toEqual([expect.stringMatching(/by its full name; write "hums"/)])
  })

  it('refuses the hook when the catalog declares no metric or event', async () => {
    expect(await fixture([], true, '')).toEqual([
      expect.stringMatching(/gives timeline\.backfill, but its data catalog declares no metric/),
    ])
  })

  it('passes once every write has its entry and the portal gives the hook', async () => {
    const data = [
      entry('zorbulon.hums', 'metric'),
      entry('zorbulon.hummed', 'event'),
      entry('zorbulon.buzzes', 'metric'),
    ]
    expect(await fixture(data, true)).toEqual([])
  })
})
