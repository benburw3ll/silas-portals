// The rules every plugins/<id>/ folder follows (ADR-0006, .claude/skills/create-plugin). Two
// kinds of check: files (static, anything that can be read) and the definition (importing the
// plugin and running core's registry on it). scripts/check-plugins.ts runs both on every plugin.
import { builtinModules } from 'node:module'
import { access, readdir, readFile } from 'node:fs/promises'
import { join, posix, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { EVENT_LABEL_CHARS, isNamedEvent } from '../../packages/sdk/src/event.ts'
import { SIZES_COMPACT, SIZES_WIDE, sizesProblems } from '../../packages/sdk/src/manifest.ts'
import { sceneProblems } from '../../packages/sdk/src/glance.ts'
import { ACTION_RISKS, checkProblem, namesDeletion } from '../../packages/sdk/src/action.ts'
import { FILE_KEEPERS, PHOTO_KEEPERS } from '../../packages/sdk/src/plugin.ts'
import { mayRunService } from '../../packages/sdk/src/service.ts'
import { sharedHelperProblems } from './check-shared-helpers.ts'

const PLUGIN_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
const NODE_MODULES: ReadonlySet<string> = new Set(builtinModules)

const exists = (path: string | URL) =>
  access(path).then(
    () => true,
    () => false,
  )

/** Every file under `dir`, relative to it, with "/" separators. */
async function filesIn(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => [])
  return entries
    .filter((e) => e.isFile() && !e.parentPath.includes('node_modules'))
    .map((e) => relative(dir, join(e.parentPath, e.name)).replaceAll('\\', '/'))
}

/**
 * The tables, indexes, views and triggers a migration creates or renames to. drizzle-kit quotes
 * names with backticks; the others are allowed too.
 */
export function createdNames(sql: string): string[] {
  const name = '[`"\\[]?([A-Za-z_][\\w]*)'
  const create = new RegExp(
    `\\bCREATE\\s+(?:UNIQUE\\s+|VIRTUAL\\s+|TEMP(?:ORARY)?\\s+)?(?:TABLE|INDEX|VIEW|TRIGGER)\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${name}`,
    'gi',
  )
  const rename = new RegExp(`\\bRENAME\\s+TO\\s+${name}`, 'gi')
  return [...sql.matchAll(create), ...sql.matchAll(rename)].map((m) => m[1] ?? '')
}

/**
 * The tables a plugin's migrations leave once all have run, given each migration's SQL in the
 * order they run: what CREATE TABLE makes, less what DROP TABLE drops, after each ALTER TABLE …
 * RENAME TO. drizzle-kit rebuilds a table as `__new_<name>`, drops the old one and renames the new.
 * Line (`-- …`) and block (`/* … *\/`) comments are dropped first: a statement in one is no table.
 */
export function liveTables(sqls: readonly string[]): string[] {
  const name = '[`"\\[]?([A-Za-z_]\\w*)[`"\\]]?'
  const statement = new RegExp(
    [
      `\\bCREATE\\s+(?:VIRTUAL\\s+)?TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${name}`,
      `\\bDROP\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?${name}`,
      `\\bALTER\\s+TABLE\\s+${name}\\s+RENAME\\s+TO\\s+${name}`,
    ].join('|'),
    'gi',
  )
  const live = new Set<string>()
  for (const sql of sqls) {
    const code = sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, '')
    for (const [, created, dropped, from, to] of code.matchAll(statement)) {
      if (created !== undefined) live.add(created)
      else if (dropped !== undefined) live.delete(dropped)
      else if (from !== undefined && to !== undefined) {
        live.delete(from)
        live.add(to)
      }
    }
  }
  return [...live]
}

/** Each migration's SQL under `dir` (plugins/<id>/migrations), in the order they run. */
async function migrationSql(dir: string): Promise<string[]> {
  const folders = (await readdir(dir, { withFileTypes: true }).catch(() => []))
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort()
  const sqls: string[] = []
  for (const folder of folders) {
    sqls.push(await readFile(join(dir, folder, 'migration.sql'), 'utf8').catch(() => ''))
  }
  return sqls
}

/**
 * Core's tables a plugin must never touch through the database it shares: the settings (the AI
 * caps, alerts, the assistant...) and the AI ledger the caps count. Only core, its admin routes
 * and the command line change them.
 */
const CORE_ONLY_TABLES = /(settings|ai_usage)\b/.source

/** Core-only tables a source file names in SQL or as a Drizzle table. */
export function coreTablesNamed(source: string): string[] {
  const quote = /[`"'[]?/.source
  const sql = new RegExp(
    String.raw`\b(?:FROM|INTO|UPDATE|JOIN|TABLE)\s+` + quote + CORE_ONLY_TABLES,
    'gi',
  )
  const drizzle = new RegExp(String.raw`\bsqliteTable\(\s*` + quote + CORE_ONLY_TABLES, 'g')
  const found = [...source.matchAll(sql), ...source.matchAll(drizzle)]
  return [...new Set(found.map((m) => (m[1] ?? '').toLowerCase()))]
}

/**
 * The source without its comments, so a comment that names a call doesn't count as one. A comment
 * starts a line or follows a space, so "photos/*.jpg" or a URL in a string stays code.
 */
const withoutComments = (source: string) =>
  source.replace(/(^|\s)\/\*[\s\S]*?\*\//g, '$1').replace(/(^|\s)\/\/.*$/gm, '$1')

/** The receiver of the call whose "." is at `dot`: the chain of names, calls and indexes. */
function chainBefore(source: string, dot: number): string {
  let i = dot - 1
  for (;;) {
    while (i >= 0 && /\s/.test(source[i] ?? '')) i--
    const c = source[i] ?? ''
    if (c === ')' || c === ']') {
      const open = c === ')' ? '(' : '['
      let depth = 0
      for (; i >= 0; i--) {
        if (source[i] === c) depth++
        else if (source[i] === open && --depth === 0) break
      }
      i--
      continue // then the callee, or what is indexed
    } else if (/[\w$#]/.test(c)) {
      while (i >= 0 && /[\w$#]/.test(source[i] ?? '')) i--
    } else break
    while (i >= 0 && /\s/.test(source[i] ?? '')) i--
    if (source[i] === '.')
      i-- // also the "." of "?."
    else break
    if (source[i] === '?') i--
  }
  return source.slice(i + 1, dot)
}

/** A chain that builds a query: it starts at a database, or calls a query builder's method. */
const QUERY_CHAIN =
  /\b(?:db|tx)\b|\.\s*(?:select|selectDistinct|insert|update|delete|where|returning|onConflictDoNothing|onConflictDoUpdate|orderBy|limit)\s*\(/

/** Modules that reach SQLite around core's database. */
const RAW_SQLITE =
  /^(?:node:sqlite|better-sqlite3|sqlite3?|libsql|@libsql\/.*|drizzle-orm\/(?:node-sqlite|better-sqlite3|libsql|d1|bun-sqlite|sqlite-proxy)(?:\/.*)?)$/

const NAME = /[A-Za-z_$][\w$]*/.source

/**
 * The names a file holds the database under, `db` and `tx` aside: `const d = ctx.db`,
 * `const { db: d } = ctx` and a `d: PluginDb`. And the names it holds a query under, built on the
 * database and not awaited: `const q = ctx.db.select()…`.
 */
function heldNames(code: string): { dbs: Set<string>; queries: Set<string> } {
  const dbs = new Set<string>()
  const queries = new Set<string>()
  const bound = new RegExp(
    String.raw`\b(?:const|let|var)\s+(${NAME})\s*(?::[^=\n]+)?=\s*(?:ctx\s*\.\s*)?(?:db|tx)\b(\s*[.?[(])?`,
    'g',
  )
  for (const m of code.matchAll(bound)) (m[2] === undefined ? dbs : queries).add(m[1] ?? '')
  const destructured = new RegExp(String.raw`\{[^{}]*\bdb\s*:\s*(${NAME})[^{}]*\}\s*=\s*ctx\b`, 'g')
  for (const m of code.matchAll(destructured)) dbs.add(m[1] ?? '')
  for (const m of code.matchAll(new RegExp(String.raw`(${NAME})\s*\??\s*:\s*PluginDb\b`, 'g'))) {
    dbs.add(m[1] ?? '')
  }
  return { dbs, queries }
}

const escaped = (name: string) => name.replaceAll('$', '\\$')

/**
 * Database access a plugin must not use (ADR-0020 rule 10): synchronous query calls, callback
 * transactions, raw SQL on the connection, and SQLite drivers of its own. A query or the database
 * held under another name counts too (heldNames()).
 */
export function syncDbCalls(source: string): string[] {
  const code = withoutComments(source)
  const found: string[] = []
  const { dbs, queries } = heldNames(code)
  for (const m of code.matchAll(/\.\s*(all|get|run|values)\s*\(\s*\)/g)) {
    const chain = chainBefore(code, m.index)
    const root = new RegExp(`^\\s*(${NAME})`).exec(chain)?.[1] ?? ''
    if (QUERY_CHAIN.test(chain) || queries.has(root) || dbs.has(root)) {
      found.push(`.${m[1] ?? ''}()`)
    }
  }
  const names = ['db', 'tx', ...[...dbs].map(escaped)].join('|')
  for (const m of code.matchAll(
    new RegExp(
      String.raw`(?<!\w)(?:${names})\s*\.\s*(transaction|run|all|get|values|\$client)\b`,
      'g',
    ),
  )) {
    found.push(m[1] === 'transaction' ? 'db.transaction(...)' : `db.${m[1] ?? ''}`)
  }
  for (const specifier of importsOf(code)) {
    if (RAW_SQLITE.test(specifier)) found.push(`"${specifier}"`)
  }
  return [...new Set(found)]
}

/**
 * Every `.all()` and `.run()` without arguments, whatever holds it: a query passed around or
 * returned by a helper runs synchronously all the same. Checked outside test/ only, where a
 * test's own runners may use the names.
 */
export function bareSyncCalls(source: string): string[] {
  const found = withoutComments(source).matchAll(/\.\s*(all|run)\s*\(\s*\)/g)
  return [...new Set([...found].map((m) => `.${m[1] ?? ''}()`))]
}

/** The module specifiers a source file imports. */
export function importsOf(source: string): string[] {
  const found = source.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g)
  return [...found].map((m) => m[1] ?? '')
}

/**
 * The other plugin `specifier` reaches, imported by `file` (relative to plugins/<id>/), or null.
 * Portals talk through core only, by names, never by importing each other's files, their
 * contracts included (ADR-0026).
 */
export function otherPluginImport(id: string, file: string, specifier: string): string | null {
  const pkg = /^@silas\/plugin-([^/]+)/.exec(specifier)
  if (pkg !== null) return pkg[1] === id ? null : (pkg[1] ?? null)
  if (!specifier.startsWith('.')) return null
  const target = posix.join('plugins', id, posix.dirname(file), specifier)
  const reached = /^plugins\/([^/]+)\//.exec(target)?.[1]
  return reached === undefined || reached === id ? null : reached
}

/**
 * Why no file of a plugin may import `specifier`, imported by `file` (relative to plugins/<id>/),
 * or null. A portal reaches core only through its ctx and @silas/sdk, and Claude only through
 * ctx.ai, which reserves against the AI caps and records every call (hard rule 3): never core's or
 * the app's own code, the Anthropic SDK, or a file outside plugins/.
 */
export function forbiddenImport(id: string, file: string, specifier: string): string | null {
  const viaCore = 'a portal reaches core only through ctx and @silas/sdk'
  const own = /^@silas\/(core|app)(?:\/|$)/.exec(specifier)?.[1]
  if (own !== undefined) return `${own === 'core' ? "core's" : "the app's"} own code; ${viaCore}`
  if (specifier.startsWith('@anthropic-ai/')) {
    return 'the Anthropic SDK; a portal reaches Claude only through ctx.ai, so every call is capped and counted'
  }
  if (!specifier.startsWith('.')) return null
  const target = posix.join('plugins', id, posix.dirname(file), specifier)
  return target.startsWith('plugins/') ? null : `a file outside plugins/; ${viaCore}`
}

/** Why `specifier` can't be imported by code that also runs in a widget window, or null. */
function browserUnsafe(specifier: string): string | null {
  if (specifier.startsWith('node:') || NODE_MODULES.has(specifier)) return 'a Node module'
  if (/(^|\/)server(\/|$)/.test(specifier)) return 'server code'
  return null
}

interface PackageJson {
  name?: unknown
  private?: unknown
  type?: unknown
  scripts?: Record<string, unknown>
  dependencies?: Record<string, unknown>
}

/** Problems with a plugin's files, without running any of its code. */
export async function checkFiles(dir: string, id: string): Promise<string[]> {
  const problems: string[] = []
  if (!PLUGIN_ID.test(id)) {
    problems.push(
      `the folder name must be a plugin id (lowercase words joined by "-"), not "${id}"`,
    )
  }
  for (const file of [
    'package.json',
    'tsconfig.json',
    'manifest.ts',
    'contract.ts',
    'server/index.ts',
    'README.md',
  ]) {
    if (!(await exists(join(dir, file)))) problems.push(`${file} is missing`)
  }

  const pkg = await readFile(join(dir, 'package.json'), 'utf8')
    .then((s) => JSON.parse(s) as PackageJson)
    .catch(() => null)
  if (pkg !== null) {
    if (pkg.name !== `@silas/plugin-${id}`) {
      problems.push(`package.json "name" must be "@silas/plugin-${id}"`)
    }
    if (pkg.private !== true) problems.push('package.json must be "private": true')
    if (pkg.type !== 'module') problems.push('package.json must be "type": "module"')
    if (pkg.dependencies?.['@silas/sdk'] !== 'workspace:*') {
      problems.push('package.json must depend on "@silas/sdk": "workspace:*"')
    }
    if (typeof pkg.scripts?.typecheck !== 'string') {
      problems.push('package.json needs a "typecheck" script')
    }
  }

  const files = await filesIn(dir)
  const tests = files.filter((f) => /^test\/.+\.test\.tsx?$/.test(f))
  if (tests.length === 0) problems.push('test/ has no *.test.ts or *.test.tsx files')

  const hasUi = files.includes('ui/index.tsx')
  if (hasUi && !files.includes('ui/tsconfig.json')) problems.push('ui/tsconfig.json is missing')
  if (files.some((f) => f.startsWith('ui/')) && !hasUi) {
    problems.push('ui/ has no index.tsx (the widget, a default export)')
  }
  if (files.some((f) => f.endsWith('.tsx')) && !files.includes('test/tsconfig.json')) {
    // test/*.tsx and the widget need the React settings; the plugin's own tsconfig is Node's.
    if (tests.some((t) => t.endsWith('.tsx'))) problems.push('test/tsconfig.json is missing')
  }

  // The contract and the widget run in widget windows too: no Node, no server code.
  const shared = files.filter(
    (f) => f === 'contract.ts' || f === 'manifest.ts' || (f.startsWith('ui/') && /\.tsx?$/.test(f)),
  )
  for (const file of shared) {
    const source = await readFile(join(dir, file), 'utf8')
    for (const specifier of importsOf(source)) {
      const why = browserUnsafe(specifier)
      if (why !== null)
        problems.push(`${file} imports ${why} ("${specifier}"); it must run in a widget too`)
    }
  }
  // Plugins share core's database, so each one's tables carry its id (ADR-0012).
  const prefix = `${id.replaceAll('-', '_')}_`
  for (const file of files.filter((f) => /^migrations\/[^/]+\/migration\.sql$/.test(f))) {
    for (const name of createdNames(await readFile(join(dir, file), 'utf8'))) {
      if (!name.startsWith(prefix)) {
        problems.push(
          `${file} creates "${name}"; this plugin's tables and indexes start with "${prefix}"`,
        )
      }
    }
  }

  // Plugins share core's database, but core's settings and AI ledger are core's alone.
  for (const file of files.filter((f) => /^(?:server|migrations)\/.*\.(?:ts|sql)$/.test(f))) {
    for (const table of coreTablesNamed(await readFile(join(dir, file), 'utf8'))) {
      problems.push(`${file} touches core's "${table}" table; only core may change it`)
    }
  }

  // One async door to the database: awaited ctx.db calls and ctx.db.batch (ADR-0020 rule 10).
  // Portals reach each other through core, never by importing each other (ADR-0026), and core and
  // Claude only through ctx (hard rule 3).
  for (const file of files.filter((f) => /\.(?:ts|tsx|mts)$/.test(f))) {
    const source = await readFile(join(dir, file), 'utf8')
    for (const specifier of importsOf(withoutComments(source))) {
      const other = otherPluginImport(id, file, specifier)
      if (other !== null) {
        problems.push(
          `${file} imports "${specifier}", which is the "${other}" plugin's; portals reach each other only through core: list its event in "listens" and parse the payload with your own schema`,
        )
      }
      const forbidden = forbiddenImport(id, file, specifier)
      if (forbidden !== null) problems.push(`${file} imports "${specifier}", ${forbidden}`)
    }
    const bare = file.startsWith('test/') ? [] : bareSyncCalls(source)
    const found = [...new Set([...syncDbCalls(source), ...bare])]
    if (found.length > 0) {
      problems.push(
        `${file} uses ${found.join(', ')}; await ctx.db queries, and send writes that must land together with ctx.db.batch`,
      )
    }
    problems.push(...sharedHelperProblems(file, source))
    // node's randomUUIDv7 can put a second id made in one millisecond before the first, and a
    // fake clock gives rows one time, so their order rests on the id (ADR-0020 rule 4).
    if (!file.startsWith('test/') && /\brandomUUIDv7\b/.test(withoutComments(source))) {
      problems.push(
        `${file} uses node's randomUUIDv7; take ids from uuidv7 in '@silas/sdk', which keeps ids made in one millisecond in order`,
      )
    }
  }

  if (hasUi) {
    const ui = await readFile(join(dir, 'ui', 'index.tsx'), 'utf8')
    if (!/export\s+default\s/.test(ui))
      problems.push('ui/index.tsx must export the widget as its default')
  }
  return problems
}

/**
 * Each migration's snapshot follows the one before it (folders in name order). drizzle-kit
 * diffs the schema against the newest snapshot, so when two branches each add a migration on
 * the same parent, the newest snapshot misses the other's tables and the next generate
 * recreates them. Run for core's migrations and each plugin's.
 */
export async function snapshotChainProblems(dir: string): Promise<string[]> {
  const names = (await readdir(dir, { withFileTypes: true }).catch(() => []))
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort()
  const problems: string[] = []
  let prev: { name: string; id: string } | undefined
  for (const name of names) {
    const text = await readFile(join(dir, name, 'snapshot.json'), 'utf8').catch(() => null)
    if (text === null) {
      problems.push(`${name} has no snapshot.json`)
      prev = undefined
      continue
    }
    const snap = JSON.parse(text) as { id?: string; prevIds?: string[] }
    if (prev !== undefined && !(snap.prevIds ?? []).includes(prev.id)) {
      problems.push(
        `${name}/snapshot.json doesn't follow ${prev.name}: its prevIds lack ${prev.id}. ` +
          'Regenerate it on top of that snapshot; never edit a merged migration.sql',
      )
    }
    prev = snap.id === undefined ? undefined : { name, id: snap.id }
  }
  return problems
}

/** What a plugin's server entry must export, as far as these checks look. */
export interface LoadedPlugin {
  manifest?: {
    id?: unknown
    name?: unknown
    experimental?: unknown
    keywords?: unknown
    devOnly?: unknown
    master?: unknown
    noNamedEvents?: unknown
    scene?: unknown
    sizes?: unknown
  }
  knows?: { dailyLine?: unknown } | null
  /** The timeline's backfill hook (#105, ADR-0086); definePlugin() leaves null without one. */
  timeline?: { backfill?: unknown } | null
  status?: unknown
  glance?: unknown
  service?: unknown
  keepPhoto?: unknown
  keepFile?: unknown
  events?: readonly { topic?: unknown; label?: unknown }[]
  migrations?: URL | null
  actions?: readonly {
    contract?: {
      name: string
      description: string
      tool: boolean
      risk?: unknown
      label?: unknown
      mutates?: unknown
      everyday?: unknown
      check?: unknown
      output?: unknown
      internal?: unknown
      automatable?: unknown
    }
  }[]
}

/**
 * The fewest words a tool's description may have. Silas picks a tool by its description alone,
 * so it says what the tool returns or changes and when to use it: "The saved notes." can't.
 */
export const MIN_TOOL_DESCRIPTION_WORDS = 8

/** What the scaffold once wrote as a tool's description (scripts/templates/plugin). */
export const placeholderDescription = (pluginName: string): string =>
  `The current state of ${pluginName}.`

/** A tool as Silas sees it: the action's name, description and input as JSON Schema. */
export interface ToolView {
  name: string
  description: string
  input: { properties?: Record<string, { description?: unknown }> }
}

const words = (text: string) => text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length

/**
 * Problems with the tools a plugin gives Silas: a description that is the scaffold's placeholder
 * or too short to choose by, and input fields without a .describe(). Nested fields aren't
 * checked: Silas reads them too, but their parent's description often covers them.
 */
export function toolProblems(pluginName: string, tools: readonly ToolView[]): string[] {
  const problems: string[] = []
  for (const tool of tools) {
    const description = tool.description.trim()
    const count = words(description)
    if (description.toLowerCase() === placeholderDescription(pluginName).toLowerCase()) {
      problems.push(
        `tool ${tool.name}: its description is the scaffold's placeholder ("${description}"); say what it returns or changes, and when Silas should use it`,
      )
    } else if (count < MIN_TOOL_DESCRIPTION_WORDS) {
      problems.push(
        `tool ${tool.name}: its description has ${String(count)} words ("${description}"); Silas picks tools by their description, so give at least ${String(MIN_TOOL_DESCRIPTION_WORDS)} on what it returns or changes and when to use it`,
      )
    }
    for (const [field, schema] of Object.entries(tool.input.properties ?? {})) {
      if (typeof schema.description !== 'string' || schema.description.trim() === '') {
        problems.push(
          `tool ${tool.name}: input field "${field}" has no .describe(); Silas reads it to fill the field in`,
        )
      }
    }
  }
  return problems
}

/** The most an `experimental` note may say: one sentence, shown wherever plugins are listed. */
export const MAX_EXPERIMENTAL_CHARS = 300

/** Problems with a manifest's `experimental` note, when it has one. */
export const experimentalProblems = (value: unknown): string[] =>
  sentenceProblems('experimental', value)

/** Problems with a manifest field that holds one sentence on why, when it is set. */
function sentenceProblems(field: string, value: unknown): string[] {
  if (value === undefined) return []
  const why = `the manifest's "${field}" must be one sentence on why`
  if (typeof value !== 'string' || value.trim() === '') return [`${why}, not empty`]
  if (value !== value.trim() || /[\r\n]/.test(value)) {
    return [`${why}, on one line without spaces around it`]
  }
  if (value.length > MAX_EXPERIMENTAL_CHARS) {
    return [`${why}, at most ${String(MAX_EXPERIMENTAL_CHARS)} characters`]
  }
  if (!/[.!?]$/.test(value)) return [`${why}, ending with a full stop`]
  return []
}

/** The most keywords a manifest may list, and the longest one. */
export const MAX_KEYWORDS = 30
export const MAX_KEYWORD_CHARS = 40

/**
 * Problems with a manifest's `keywords` (#140), when it has them: lowercase words, one to three
 * each, every one once. A message with one gets the portal's tools.
 */
export function keywordProblems(value: unknown): string[] {
  if (value === undefined) return []
  const why = 'the manifest\'s "keywords" must be'
  if (!Array.isArray(value)) return [`${why} a list of words`]
  if (value.length > MAX_KEYWORDS) return [`${why} at most ${String(MAX_KEYWORDS)} words`]
  const problems: string[] = []
  const seen = new Set<string>()
  for (const k of value as unknown[]) {
    const ok =
      typeof k === 'string' &&
      k.length <= MAX_KEYWORD_CHARS &&
      /^[\p{Ll}\p{N}]+(?:[ -][\p{Ll}\p{N}]+){0,2}$/u.test(k)
    if (!ok) {
      problems.push(
        `${why} lowercase words, one to three each, at most ${String(MAX_KEYWORD_CHARS)} characters: "${String(k)}" isn't`,
      )
    } else if (seen.has(k)) problems.push(`${why} listed once each: "${k}" repeats`)
    else seen.add(k)
  }
  return problems
}

/**
 * Every portal that isn't `devOnly` has a portal master and a `knows.dailyLine` hook (ADR-0025).
 * Its shape (`may`, nudges, wants) is core's registry check, run below.
 */
export function masterPresenceProblems(def: LoadedPlugin): string[] {
  if (def.manifest?.devOnly === true) return []
  const problems: string[] = []
  if (def.manifest?.master === undefined) {
    problems.push('the manifest has no portal master (`master: defineMaster(...)`, ADR-0025)')
  }
  if (typeof def.knows?.dailyLine !== 'function') {
    problems.push('definePlugin() has no `knows.dailyLine` hook (ADR-0025)')
  }
  return problems
}

/**
 * Every plugin reports its state (#206): `definePlugin({ status })`, ready, needs setup with the
 * step or failing with the cause, from what it stored. Dev-only ones too: the empty-home test
 * asks each portal that runs.
 */
export function statusPresenceProblems(def: LoadedPlugin): string[] {
  return typeof def.status === 'function'
    ? []
    : [
        'definePlugin() has no `status` hook (#206): say whether the portal is ready, needs setup (with the step) or is failing (with the cause), from what it stored',
      ]
}

/**
 * Every plugin declares at least one named event, an event other than "<id>.updated" that other
 * portals, automations and nudges can listen to (ADR-0026, #205), or says why it has none in its
 * manifest's `noNamedEvents`. Their payloads' shape is core's registry check, run below.
 */
export function namedEventPresenceProblems(def: LoadedPlugin): string[] {
  const named = (def.events ?? []).filter(
    (e) => typeof e.topic === 'string' && isNamedEvent(e.topic),
  )
  const none = def.manifest?.noNamedEvents
  if (none === undefined) {
    return named.length > 0
      ? []
      : [
          'it declares no named event (ADR-0026): add one that says what happened, such as "<id>.logged" with ids, numbers and enums, or say why there is none in the manifest\'s "noNamedEvents"',
        ]
  }
  if (named.length > 0) {
    return ['the manifest\'s "noNamedEvents" says it has none, but it declares named events']
  }
  return sentenceProblems('noNamedEvents', none)
}

/**
 * Problems with the manifest's `scene` field (#388): a known glyph, views of the known shapes with
 * unique ids, and a `glance` hook exactly when it declares a view with a payload. A `card` has
 * none (ADR-0032): its portal's own page draws it, so it needs no hook.
 */
export function scenePresenceProblems(def: LoadedPlugin): string[] {
  const scene = def.manifest?.scene
  const problems = sceneProblems(scene)
  const views = (scene as { glance?: unknown } | undefined)?.glance
  const declares =
    Array.isArray(views) && views.some((v) => (v as { shape?: unknown } | null)?.shape !== 'card')
  const hook = typeof def.glance === 'function'
  if (declares && !hook) {
    problems.push(
      `the manifest's "scene.glance" declares views, but definePlugin() has no \`glance\` hook`,
    )
  }
  if (!declares && hook) {
    problems.push(
      `definePlugin() has a \`glance\` hook, but the manifest's "scene.glance" declares no view`,
    )
  }
  return problems
}

/**
 * Every portal with a body (`ui/index.tsx`) declares its sizes on the desktop (ADR-0069, decision
 * 6): the shell lays the pane, the grown console and the tiles out from them. Declared sizes are
 * in bounds, as defineManifest() holds them.
 */
export function sizesPresenceProblems(def: LoadedPlugin, hasBody: boolean): string[] {
  const sizes = def.manifest?.sizes
  if (sizes !== undefined) return sizesProblems(sizes as Parameters<typeof sizesProblems>[0])
  if (!hasBody) return []
  const n = String
  const [least, most] = [SIZES_WIDE.least, SIZES_WIDE.most]
  return [
    `it has a body (ui/index.tsx), but the manifest has no "sizes" (ADR-0069): add sizes: { compact: { width }, wide: { width, height }, tile }, with compact the least width the body lays out at in the console's pane (${n(SIZES_COMPACT.least)} to ${n(SIZES_COMPACT.most)}), wide the pane it asks for while the console is grown (${n(least.width)} to ${n(most.width)} wide, ${n(least.height)} to ${n(most.height)} tall) and tile its glance tile's grid columns (1 or 2)`,
  ]
}

/**
 * A `service` runs for as long as core does, and is how a portal listens on the network
 * (ADR-0034): only a portal on SERVICE_PORTALS may have one, so a new listener needs its own ADR.
 */
export function serviceProblems(def: LoadedPlugin): string[] {
  if (def.service === undefined || def.service === null) return []
  const id = String(def.manifest?.id)
  if (mayRunService(id)) return []
  return [
    `definePlugin() has a \`service\`, but "${id}" is not on SERVICE_PORTALS (packages/sdk/src/service.ts): a service listens on the network, so a new one needs its own ADR first (ADR-0034)`,
  ]
}

/**
 * A portal that keeps every door photo (ADR-0041) is on PHOTO_KEEPERS: it sees every photo the
 * owner sends, so a new one needs its own ADR first.
 */
export function keepPhotoProblems(def: LoadedPlugin): string[] {
  if (def.keepPhoto === undefined || def.keepPhoto === null) return []
  const id = String(def.manifest?.id)
  if (PHOTO_KEEPERS.includes(id)) return []
  return [
    `definePlugin() has a \`keepPhoto\`, but "${id}" is not on PHOTO_KEEPERS (packages/sdk/src/plugin.ts): a keeper sees every photo the owner sends, so a new one needs its own ADR first (ADR-0041)`,
  ]
}

/**
 * A portal that keeps every video and file the owner sends (ADR-0078) is on FILE_KEEPERS: it
 * holds whatever comes, so a new one needs its own ADR first.
 */
export function keepFileProblems(def: LoadedPlugin): string[] {
  if (def.keepFile === undefined || def.keepFile === null) return []
  const id = String(def.manifest?.id)
  if (FILE_KEEPERS.includes(id)) return []
  return [
    `definePlugin() has a \`keepFile\`, but "${id}" is not on FILE_KEEPERS (packages/sdk/src/plugin.ts): a keeper holds every file the owner sends, so a new one needs its own ADR first (ADR-0078)`,
  ]
}

/**
 * An action whose name says it deletes carries `risk: 'delete'`, so Silas never offers to let it
 * run without asking (#515); a `risk` is one of ACTION_RISKS.
 */
export function riskProblems(def: LoadedPlugin): string[] {
  return (def.actions ?? []).flatMap(({ contract }) => {
    if (contract === undefined) return []
    const { name, risk } = contract
    if (risk !== undefined && !(ACTION_RISKS as readonly unknown[]).includes(risk)) {
      return [`action "${name}": risk must be one of ${ACTION_RISKS.join(', ')}`]
    }
    if (namesDeletion(name) && risk !== 'delete') {
      return [`action "${name}": its name says it deletes, so it needs risk: 'delete' (#515)`]
    }
    return []
  })
}

/**
 * A portal marks at most `limit` tools `everyday` (ADR-0085, core's PORTAL_LOADED_TOOLS): past
 * the limit a turn that loads it loads those in full and finds the rest by search, so more marks
 * than it can load say nothing.
 */
export function everydayProblems(def: LoadedPlugin, limit: number): string[] {
  const marked = (def.actions ?? []).filter(({ contract }) => contract?.everyday === true).length
  return marked <= limit
    ? []
    : [
        `${String(marked)} actions are marked everyday, past the limit of ${String(limit)} (PORTAL_LOADED_TOOLS, ADR-0085): mark only the tools an ordinary day asks for; the rest are found by search`,
      ]
}

/**
 * A tool that changes something has a `label` (#1117): a change Silas holds waits in a list the
 * owner reads, and the label is what names it there, so no list ever shows an action's dotted
 * name. Its `describe` hook may say more per call; the label is the words without one.
 */
export function labelProblems(def: LoadedPlugin): string[] {
  return (def.actions ?? []).flatMap(({ contract }) => {
    if (contract?.tool !== true || contract.mutates !== true) return []
    const label = typeof contract.label === 'string' ? contract.label.trim() : ''
    return label !== '' && label !== contract.name
      ? []
      : [
          `action "${contract.name}": a tool that changes something needs a label, the few words a waiting list names it by ("Tick a food"), never its name (#1117)`,
        ]
  })
}

/**
 * A `check` action (ADR-0088) is a read a rule may ask about now. It changes nothing, stays
 * automatable and answers a flat object of booleans, numbers and enums: never free text, which
 * could carry the owner's words into a rule. It has a `label` too, the words a rule's summary
 * reads it by. defineAction() refuses the shape itself; this names it for a contract built any
 * other way, and asks for the label.
 */
export function checkActionProblems(def: LoadedPlugin): string[] {
  return (def.actions ?? []).flatMap(({ contract }) => {
    if (contract?.check !== true) return []
    const problems: string[] = []
    const shape = checkProblem(contract as Parameters<typeof checkProblem>[0])
    if (shape !== null) problems.push(`action "${contract.name}" is a check: ${shape} (ADR-0088)`)
    const label = typeof contract.label === 'string' ? contract.label.trim() : ''
    if (label === '' || label === contract.name) {
      problems.push(
        `action "${contract.name}" is a check: it needs a label, the few words a rule's summary reads it by ("Today's weigh-in"), never its name (ADR-0088)`,
      )
    }
    return problems
  })
}

/**
 * An event's `label` (#1351) is a short clause that reads after "When" on an automation waiting
 * for Save: at most EVENT_LABEL_CHARS characters, not empty, and no full stop at its end.
 */
export function eventLabelProblems(def: LoadedPlugin): string[] {
  return (def.events ?? []).flatMap(({ topic, label }) => {
    if (label === undefined) return []
    const text = typeof label === 'string' ? label.trim() : ''
    const why = `event "${String(topic)}": its label`
    if (text === '') return [`${why} is a short clause, never empty (#1351)`]
    if (text.length > EVENT_LABEL_CHARS) {
      return [
        `${why} is ${String(text.length)} characters, over ${String(EVENT_LABEL_CHARS)} (#1351)`,
      ]
    }
    return text.endsWith('.')
      ? [`${why} reads after "When", so it ends with no full stop (#1351)`]
      : []
  })
}

/** The data catalog's entries a plugin's master declares (#106), as far as these checks read them. */
function dataEntriesOf(def: LoadedPlugin): { name?: unknown; kind?: unknown; readBy?: unknown }[] {
  const master = def.manifest?.master as { knows?: { data?: unknown } } | undefined
  const data = master?.knows?.data
  return Array.isArray(data) ? (data as { name?: unknown; kind?: unknown; readBy?: unknown }[]) : []
}

/**
 * The data catalog's refusals (#106, ADR-0020 rule 8): every table the plugin's migrations leave
 * (`tables`, from liveTables()) has a `kind: 'table'` entry in its master's `knows.data`, every
 * table entry names one of those tables, and every tool is in some entry's `readBy`, so #112 can
 * tell what a tool's result carries. The entries' own shape (kind, unit, class, a `readBy` that
 * names its own actions) is masterProblems()', which core's registry runs in checkDefinition().
 */
export function dataCatalogProblems(def: LoadedPlugin, tables: readonly string[]): string[] {
  const id = String(def.manifest?.id)
  const entries = dataEntriesOf(def)
  const problems: string[] = []
  const named = new Set(entries.filter((e) => e.kind === 'table').map((e) => e.name))
  for (const table of tables) {
    if (!named.has(table)) {
      problems.push(
        `${id}: table "${table}" has no data catalog entry; add one with kind 'table', its class and the actions that read it to the master's knows.data (#106)`,
      )
    }
  }
  for (const name of named) {
    if (typeof name === 'string' && !tables.includes(name)) {
      problems.push(
        `${id}: the data catalog entry "${name}" names no table its migrations leave; fix the name or remove the entry (#106)`,
      )
    }
  }
  // Timeline metrics and event kinds (#105) are checked against the server code's timeline writes
  // (timelineNameProblems()) and the backfill hook (timelineHookProblems()).
  const readBy = new Set<unknown>(
    entries.flatMap((e): unknown[] => (Array.isArray(e.readBy) ? (e.readBy as unknown[]) : [])),
  )
  for (const { contract } of def.actions ?? []) {
    if (contract?.tool !== true || readBy.has(contract.name)) continue
    problems.push(
      `${id}: tool "${contract.name}" is in no data catalog entry's readBy; add it to the entries whose data its result carries (#106)`,
    )
  }
  return problems
}

/** A metric or an event kind a server file writes to the timeline by a string literal. */
export interface TimelineWrite {
  kind: 'metric' | 'event'
  name: string
}

/** The text between the "(" at `open` and its ")", or to the end when it never closes. */
function argsAt(code: string, open: number): string {
  let depth = 0
  for (let i = open; i < code.length; i++) {
    const c = code[i]
    if (c === '(' || c === '[' || c === '{') depth++
    else if ((c === ')' || c === ']' || c === '}') && --depth === 0) return code.slice(open + 1, i)
  }
  return code.slice(open + 1)
}

/** What follows the first comma outside brackets in `args`, or null with only one argument. */
function secondArg(args: string): string | null {
  let depth = 0
  for (let i = 0; i < args.length; i++) {
    const c = args[i]
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') depth--
    else if (c === ',' && depth === 0) return args.slice(i + 1)
  }
  return null
}

/**
 * The timeline writes a server file names with a string literal (#105, ADR-0086): each
 * `.metric('<name>'` and `.event('<name>'` called on a timeline (`ctx.timeline`, any chain ending
 * in `timeline`) or on a day writer (the parameter of a `rewriteDay(day, (w) => …)` callback, or
 * a name typed `TimelineDayWriter`). A computed name, or a timeline or writer kept under another
 * name, isn't seen here: core and fakeContext() refuse it when it runs.
 */
export function timelineWrites(source: string): TimelineWrite[] {
  const code = withoutComments(source)
  const writers = new Set<string>()
  for (const m of code.matchAll(/\brewriteDay\s*\(/g)) {
    const callback = secondArg(argsAt(code, m.index + m[0].length - 1))
    const param =
      callback === null
        ? undefined
        : /^\s*(?:async\s+)?(?:function\s*[\w$]*\s*)?\(?\s*([A-Za-z_$][\w$]*)/.exec(callback)?.[1]
    if (param !== undefined) writers.add(param)
  }
  for (const m of code.matchAll(/([A-Za-z_$][\w$]*)\s*\??\s*:\s*TimelineDayWriter\b/g)) {
    writers.add(m[1] ?? '')
  }
  const found: TimelineWrite[] = []
  for (const m of code.matchAll(/\.\s*(metric|event)\s*\(\s*(['"`])([^'"`$]*)\2/g)) {
    const chain = chainBefore(code, m.index).replace(/\s+/g, '')
    if (!/(?:^|[.?])timeline$/.test(chain) && !writers.has(chain)) continue
    found.push({ kind: m[1] === 'event' ? 'event' : 'metric', name: m[3] ?? '' })
  }
  return found
}

/** The metric and event entries of a plugin's data catalog (#105, #106). */
function timelineEntriesOf(def: LoadedPlugin): { name?: unknown; kind?: unknown }[] {
  return dataEntriesOf(def).filter((e) => e.kind === 'metric' || e.kind === 'event')
}

/**
 * The timeline writes with no entry (#105, ADR-0086): each name a server file writes, by `file`,
 * needs a data catalog entry `<id>.<name>` of its kind in the master's `knows.data`, the entry
 * core checks every write against when it runs.
 */
export function timelineNameProblems(
  def: LoadedPlugin,
  writes: readonly (TimelineWrite & { file: string })[],
): string[] {
  const id = String(def.manifest?.id)
  const entries = timelineEntriesOf(def)
  const problems = new Set<string>()
  for (const { kind, name, file } of writes) {
    const full = name.startsWith(`${id}.`) ? name : `${id}.${name}`
    if (name === full) {
      problems.add(
        `${id}: ${file} writes the timeline ${kind} "${name}" by its full name; write "${name.slice(id.length + 1)}", the short name of its entry (#105)`,
      )
    } else if (!entries.some((e) => e.name === full && e.kind === kind)) {
      problems.add(
        `${id}: ${file} writes the timeline ${kind} "${name}", which has no data catalog entry "${full}" of kind '${kind}'; declare it in the master's knows.data, with its unit (#105)`,
      )
    }
  }
  return [...problems]
}

/**
 * The backfill hook and the entries go together (#105, ADR-0086): a portal whose catalog declares
 * a metric or an event gives `timeline.backfill`, so core can fill the timeline from its own
 * tables, and a portal with the hook declares what it writes.
 */
export function timelineHookProblems(def: LoadedPlugin): string[] {
  const id = String(def.manifest?.id)
  const declared = timelineEntriesOf(def).length > 0
  const hook = typeof def.timeline?.backfill === 'function'
  if (declared && !hook) {
    return [
      `${id}: its data catalog declares timeline metrics or events, but it gives no timeline.backfill; add definePlugin({ timeline: { backfill } }), which rewrites each day from its own tables (#105, ADR-0086)`,
    ]
  }
  if (hook && !declared) {
    return [
      `${id}: it gives timeline.backfill, but its data catalog declares no metric or event; declare each one it writes in the master's knows.data (#105, ADR-0086)`,
    ]
  }
  return []
}

/** Every timeline write in a plugin's server code, by file (server/…, tests left out). */
async function serverTimelineWrites(dir: string): Promise<(TimelineWrite & { file: string })[]> {
  const server = join(dir, 'server')
  const writes: (TimelineWrite & { file: string })[] = []
  for (const file of await filesIn(server)) {
    if (!/\.tsx?$/.test(file) || /\.test\.tsx?$/.test(file)) continue
    const source = await readFile(join(server, file), 'utf8')
    for (const w of timelineWrites(source)) writes.push({ ...w, file: `server/${file}` })
  }
  return writes
}

/**
 * Problems with the plugin's definition: imports server/index.ts and manifest.ts, then runs
 * core's registry checks (names, prefixes, schemas) on it.
 */
export async function checkDefinition(dir: string, id: string): Promise<string[]> {
  const problems: string[] = []
  let def: LoadedPlugin
  try {
    const mod = (await import(pathToFileURL(join(dir, 'server', 'index.ts')).href)) as {
      default?: LoadedPlugin
    }
    if (mod.default === undefined) return ['server/index.ts has no default export (definePlugin)']
    def = mod.default
  } catch (err) {
    return [`server/index.ts doesn't load: ${err instanceof Error ? err.message : String(err)}`]
  }
  if (def.manifest?.id !== id) {
    problems.push(`the manifest's id is "${String(def.manifest?.id)}", but the folder is "${id}"`)
  }
  problems.push(...experimentalProblems(def.manifest?.experimental))
  problems.push(...keywordProblems(def.manifest?.keywords))
  problems.push(...masterPresenceProblems(def))
  problems.push(...statusPresenceProblems(def))
  problems.push(...namedEventPresenceProblems(def))
  problems.push(...scenePresenceProblems(def))
  problems.push(...sizesPresenceProblems(def, await exists(join(dir, 'ui', 'index.tsx'))))
  problems.push(...serviceProblems(def))
  problems.push(...keepPhotoProblems(def))
  problems.push(...keepFileProblems(def))
  problems.push(...riskProblems(def))
  problems.push(...labelProblems(def))
  problems.push(...checkActionProblems(def))
  // Core's limit, read where core keeps it (ADR-0085).
  const { PORTAL_LOADED_TOOLS } = await import('../../apps/core/src/assistant/budget.ts')
  problems.push(...everydayProblems(def, PORTAL_LOADED_TOOLS))
  problems.push(...eventLabelProblems(def))
  problems.push(
    ...dataCatalogProblems(def, liveTables(await migrationSql(join(dir, 'migrations')))),
  )
  problems.push(...timelineNameProblems(def, await serverTimelineWrites(dir)))
  problems.push(...timelineHookProblems(def))
  if (def.migrations instanceof URL && !(await exists(def.migrations))) {
    problems.push('the migrations folder it names does not exist')
  }
  try {
    const { PluginRegistry } = await import('../../apps/core/src/plugins/registry.ts')
    new PluginRegistry([def as never])
  } catch (err) {
    problems.push(err instanceof Error ? err.message : String(err))
    return problems
  }
  // The registry passed every input schema, so each one converts as core converts it for Claude.
  const { actionSchemas } = await import('../../apps/core/src/plugins/tools.ts')
  const tools = (def.actions ?? []).flatMap(({ contract }) =>
    contract?.tool === true
      ? [
          {
            name: contract.name,
            description: contract.description,
            input: actionSchemas(contract as never).input,
          },
        ]
      : [],
  )
  problems.push(...toolProblems(String(def.manifest?.name), tools))
  return problems
}

/**
 * Problems across every plugin together (ADR-0026): each `listens` topic is some plugin's event
 * (or core's), and each `uses` name some plugin's action. An unknown one fails; one named by an
 * old alias is only a warning. Each `tabOf` names a portal that is not a tab (ADR-0068).
 */
export async function listensAcross(
  dirs: readonly string[],
): Promise<{ plugin: string; problem: string; fatal: boolean }[]> {
  const defs: unknown[] = []
  for (const dir of dirs) {
    try {
      const mod = (await import(pathToFileURL(join(dir, 'server', 'index.ts')).href)) as {
        default?: unknown
      }
      // One that doesn't load is checkDefinition()'s problem; the rest are still checked.
      if (mod.default !== undefined) defs.push(mod.default)
    } catch {
      continue
    }
  }
  const { listensTargets, usesTargets } = await import('../../apps/core/src/plugins/registry.ts')
  const listens = listensTargets(defs as never).map(({ plugin, topic, problem }) =>
    problem === 'alias'
      ? {
          plugin,
          problem: `"listens" names "${topic}", an old alias: name the event's topic now`,
          fatal: false,
        }
      : {
          plugin,
          problem: `"listens" names "${topic}", which no plugin declares (or core's events)`,
          fatal: true,
        },
  )
  // Each `uses` name is some plugin's action (#157); an old alias still works, with a warning.
  const uses = usesTargets(defs as never).map(({ plugin, action, problem }) =>
    problem === 'alias'
      ? {
          plugin,
          problem: `"uses" names "${action}", an old alias: name the action now`,
          fatal: false,
        }
      : { plugin, problem: `"uses" names "${action}", which no plugin declares`, fatal: true },
  )
  return [...listens, ...uses, ...internalUses(defs), ...tabOfAcross(defs)]
}

/**
 * Each `tabOf` (ADR-0068 decision 7) names another portal that is not a tab itself: one level of
 * tabs, under a portal that has its own row in the console's rail.
 */
export function tabOfAcross(
  defs: readonly unknown[],
): { plugin: string; problem: string; fatal: boolean }[] {
  const manifests = (defs as { manifest?: { id?: unknown; tabOf?: unknown } }[]).flatMap(
    ({ manifest }) => (typeof manifest?.id === 'string' ? [{ ...manifest, id: manifest.id }] : []),
  )
  const tabOf = new Map(manifests.map((m) => [m.id, m.tabOf]))
  return manifests.flatMap(({ id, tabOf: main }) => {
    if (main === undefined) return []
    const problem =
      typeof main !== 'string'
        ? '"tabOf" must be a portal id'
        : main === id
          ? '"tabOf" names the portal itself'
          : !tabOf.has(main)
            ? `"tabOf" names "${main}", which no plugin is`
            : tabOf.get(main) !== undefined
              ? `"tabOf" names "${main}", which is a tab itself`
              : null
    return problem === null ? [] : [{ plugin: id, problem, fatal: true }]
  })
}

interface UsesDef {
  manifest?: { id?: string; uses?: readonly string[] }
  actions?: readonly {
    contract?: { name?: string; internal?: boolean; aliases?: readonly string[] }
  }[]
}

/**
 * Each `uses` name that is an internal action, or one of its aliases: only core's own code calls
 * one (ADR-0036 decision 6), so no portal may name it.
 */
export function internalUses(
  defs: readonly unknown[],
): { plugin: string; problem: string; fatal: boolean }[] {
  const internal = new Set<string>()
  for (const def of defs as UsesDef[]) {
    for (const { contract } of def.actions ?? []) {
      if (contract?.internal !== true || contract.name === undefined) continue
      internal.add(contract.name)
      for (const alias of contract.aliases ?? []) internal.add(alias)
    }
  }
  return (defs as UsesDef[]).flatMap(({ manifest }) =>
    (manifest?.uses ?? [])
      .filter((name) => internal.has(name))
      .map((name) => ({
        plugin: String(manifest?.id),
        problem: `"uses" names "${name}", which only core may call (internal)`,
        fatal: true,
      })),
  )
}
