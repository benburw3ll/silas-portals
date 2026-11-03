// Writes the compiled-in plugin lists: core's servers and the UI app's widgets. With --check it
// only reports whether they are current; pnpm check runs it that way.
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  findPlugins,
  findWidgets,
  PLUGINS_MODULE,
  renderPluginsModule,
  renderWidgetsModule,
  WIDGETS_MODULE,
} from './lib/plugins.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const pluginsDir = join(root, 'plugins')
const widgets = await findWidgets(pluginsDir)
const files = [
  { path: PLUGINS_MODULE, expected: renderPluginsModule(await findPlugins(pluginsDir), widgets) },
  { path: WIDGETS_MODULE, expected: renderWidgetsModule(widgets) },
]

let stale = false
for (const { path, expected } of files) {
  const target = join(root, path)
  const current = (await readFile(target, 'utf8').catch(() => '')).replaceAll('\r\n', '\n')
  if (current === expected) continue
  if (process.argv.includes('--check')) {
    console.error(`${path} is out of date. Run: pnpm gen:plugins`)
    stale = true
  } else {
    await writeFile(target, expected)
    console.log(`Wrote ${path}`)
  }
}
if (stale) process.exit(1)
