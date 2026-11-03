// Writes a new plugin from scripts/templates/plugin: every file a plugin needs, already passing
// the plugin checks, tests and lint, for the author to turn into the real thing.
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

export const TEMPLATES = fileURLToPath(new URL('../templates/plugin/', import.meta.url))

const PLUGIN_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
/** Core keeps these ids for itself. */
const RESERVED = new Set(['core', 'legacy'])

export interface ScaffoldOptions {
  /** plugins/<id>; lowercase words joined by "-". */
  id: string
  /** As shown in the widget's title; defaults to the id in title case. */
  name?: string
  family?: 'glass' | 'panel'
  description?: string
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

export const fill = (template: string, vars: Readonly<Record<string, string>>): string =>
  template.replace(/__([A-Z]+)__/g, (match, key: string) => vars[key] ?? match)

/** Writes plugins/<id>/ under `pluginsDir`; returns the files written, relative to it. */
export async function scaffoldPlugin(pluginsDir: string, opts: ScaffoldOptions): Promise<string[]> {
  const { id } = opts
  if (!PLUGIN_ID.test(id) || id.length > 32) {
    throw new ScaffoldError(
      `"${id}" is not a plugin id: use lowercase words joined by "-", like "sleep" or "hue-lights".`,
    )
  }
  if (RESERVED.has(id)) throw new ScaffoldError(`"${id}" is reserved for core.`)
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
  const vars = {
    ID: id,
    NAME: name,
    FAMILY: opts.family ?? 'glass',
    DESCRIPTION: opts.description ?? `${name}.`,
  }
  const templates = (await readdir(TEMPLATES, { recursive: true, withFileTypes: true }))
    .filter((e) => e.isFile() && e.name.endsWith('.tmpl'))
    .map((e) => join(e.parentPath, e.name))
  const written: string[] = []
  for (const template of templates) {
    const rel = relative(TEMPLATES, template).replace(/\.tmpl$/, '')
    const out = join(target, rel)
    await mkdir(dirname(out), { recursive: true })
    await writeFile(out, fill(await readFile(template, 'utf8'), vars))
    written.push(join(id, rel).replaceAll('\\', '/'))
  }
  return written.sort()
}
