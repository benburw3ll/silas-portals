// Writes a new plugin from scripts/templates/plugin: every file a plugin needs, already passing
// the plugin checks, tests and lint, for the author to turn into the real thing. Options add a
// Telegram command, an alert, a table with its migration, or keep the plugin dev-only.
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CORE_COMMANDS } from '../../apps/core/src/plugins/registry.ts'

export const TEMPLATES = fileURLToPath(new URL('../templates/plugin/', import.meta.url))

const PLUGIN_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
/** Core keeps these ids for itself. */
const RESERVED = new Set(['core', 'legacy'])

/** The parts a template can leave in or out, with `//#if <part>` ... `//#end` lines. */
export const SCAFFOLD_PARTS = ['command', 'alert', 'table', 'devOnly'] as const
export type ScaffoldPart = (typeof SCAFFOLD_PARTS)[number]

export interface ScaffoldOptions {
  /** plugins/<id>; lowercase words joined by "-". */
  id: string
  /** As shown in the widget's title; defaults to the id in title case. */
  name?: string
  family?: 'glass' | 'panel'
  description?: string
  /** A Telegram command, /<id> with "-" as "_" (ADR-0014). */
  command?: boolean
  /** An alert, sent by an evening job and off until the owner turns it on (ADR-0015). */
  alert?: boolean
  /** A table, `<id>_days`, with its first migration (ADR-0012, ADR-0020). */
  table?: boolean
  /** `devOnly: true` in the manifest. */
  devOnly?: boolean
  /** When it is scaffolded, for the migration's folder name; now by default. */
  now?: Date
}

export class ScaffoldError extends Error {
  override name = 'ScaffoldError'
}

/** "hue-lights" becomes "Hue Lights". */
const titleCase = (id: string) =>
  id
    .split('-')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ')

/** drizzle-kit's migration folder stamp, in UTC: 20260102030405. */
const stamp = (at: Date) => at.toISOString().replace(/\D/g, '').slice(0, 14)

/** Text for inside '…', "…" (and JSON) or `…`; prettier then picks the quotes. */
const inSingleQuotes = (text: string) => text.replace(/[\\']/g, '\\$&')
const inDoubleQuotes = (text: string) => JSON.stringify(text).slice(1, -1)
const inBackticks = (text: string) => text.replace(/[\\`]|\$\{/g, '\\$&')

export const fill = (template: string, vars: Readonly<Record<string, string>>): string =>
  template.replace(/__([A-Z]+)__/g, (match, key: string) => vars[key] ?? match)

const IF = /^\s*\/\/#if (!?)(\w+)\s*$/
const END = /^\s*\/\/#end\s*$/

/**
 * Keeps the lines between `//#if <part>` and `//#end` when the part is on (`//#if !<part>` when
 * it is off), and drops the marker lines. Blocks nest.
 */
export function keepParts(template: string, on: ReadonlySet<string>): string {
  const open: boolean[] = []
  const out: string[] = []
  for (const line of template.split('\n')) {
    const cond = IF.exec(line)
    if (cond !== null) {
      const [, not = '', part = ''] = cond
      if (!(SCAFFOLD_PARTS as readonly string[]).includes(part)) {
        throw new Error(`unknown template part "${part}"`)
      }
      open.push(on.has(part) !== (not === '!'))
    } else if (END.test(line)) {
      if (open.pop() === undefined) throw new Error('//#end without //#if')
    } else if (open.every(Boolean)) out.push(line)
  }
  if (open.length > 0) throw new Error('//#if without //#end')
  return out.join('\n')
}

/** Writes plugins/<id>/ under `pluginsDir`; returns the files written, relative to it. */
export async function scaffoldPlugin(pluginsDir: string, opts: ScaffoldOptions): Promise<string[]> {
  const { id } = opts
  if (!PLUGIN_ID.test(id) || id.length > 32) {
    throw new ScaffoldError(
      `"${id}" is not a plugin id: use lowercase words joined by "-", like "sleep" or "hue-lights".`,
    )
  }
  if (RESERVED.has(id)) throw new ScaffoldError(`"${id}" is reserved for core.`)
  const command = id.replaceAll('-', '_')
  if (opts.command === true && CORE_COMMANDS.has(command)) {
    throw new ScaffoldError(`/${command} is core's own command: pick another id for --command.`)
  }
  const target = join(pluginsDir, id)
  if (
    await stat(target).then(
      () => true,
      () => false,
    )
  ) {
    throw new ScaffoldError(`plugins/${id} already exists.`)
  }
  const name = opts.name ?? titleCase(id)
  const description = opts.description ?? `${name}.`
  if (/[\r\n]/.test(name + description)) {
    throw new ScaffoldError('The name and the description are one line each.')
  }
  const vars = {
    ID: id,
    // As written, for comments and Markdown; escaped for each kind of string literal.
    NAME: name,
    SQNAME: inSingleQuotes(name),
    DQNAME: inDoubleQuotes(name),
    BTNAME: inBackticks(name),
    FAMILY: opts.family ?? 'glass',
    DESCRIPTION: description,
    SQDESCRIPTION: inSingleQuotes(description),
    DQDESCRIPTION: inDoubleQuotes(description),
    COMMAND: command,
    TABLE: command,
    STAMP: stamp(opts.now ?? new Date()),
    UUID: randomUUID(),
  }
  const on = new Set<string>(SCAFFOLD_PARTS.filter((p) => opts[p] === true))
  const templates = (await readdir(TEMPLATES, { recursive: true, withFileTypes: true }))
    .filter((e) => e.isFile() && e.name.endsWith('.tmpl'))
    .map((e) => join(e.parentPath, e.name))
  const written: string[] = []
  for (const template of templates) {
    const rel = fill(relative(TEMPLATES, template).replace(/\.tmpl$/, ''), vars)
    const text = fill(keepParts(await readFile(template, 'utf8'), on), vars)
    // A file that is all one part (the table's schema) is only written with that part.
    if (text.trim() === '') continue
    const out = join(target, rel)
    await mkdir(dirname(out), { recursive: true })
    await writeFile(out, text)
    written.push(join(id, rel).replaceAll('\\', '/'))
  }
  return written.sort()
}
