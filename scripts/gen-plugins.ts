// Writes core's compiled-in plugin list. With --check it only reports whether the file is
// current; pnpm check runs it that way.
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { findPlugins, PLUGINS_MODULE, renderPluginsModule } from './lib/plugins.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const target = join(root, PLUGINS_MODULE)
const expected = renderPluginsModule(await findPlugins(join(root, 'plugins')))
const current = (await readFile(target, 'utf8').catch(() => '')).replaceAll('\r\n', '\n')

if (process.argv.includes('--check')) {
  if (current !== expected) {
    console.error(`${PLUGINS_MODULE} is out of date. Run: pnpm gen:plugins`)
    process.exit(1)
  }
} else if (current !== expected) {
  await writeFile(target, expected)
  console.log(`Wrote ${PLUGINS_MODULE}`)
}
