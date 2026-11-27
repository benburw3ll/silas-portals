// Writes the compiled-in plugin lists: core's servers, the UI app's widgets and the hosts the
// browser extension may ask the owner for (ADR-0051), and docs/catalog.md, the data catalog
// (#106). With --check it only reports whether they are current; pnpm check runs it that way.
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { format, resolveConfig } from 'prettier'
import { CORE_DATA } from '../apps/core/src/db/schema/data-catalog.ts'
import { sceneOf, type SceneDeclaration } from '../packages/sdk/src/glance.ts'
import { DATA_CATALOG_DOC, renderDataCatalog, type CatalogSection } from './lib/data-catalog-doc.ts'
import {
  findPlugins,
  findWidgets,
  HOSTS_MODULE,
  PLUGINS_MODULE,
  renderHostsModule,
  renderPluginsModule,
  renderWidgetsModule,
  WIDGETS_MODULE,
  type WidgetScene,
  type WidgetWide,
} from './lib/plugins.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const pluginsDir = join(root, 'plugins')
const widgets = await findWidgets(pluginsDir)
// Each widget's scene declaration (#388), read from its manifest as core reads it, and its
// `sizes.wide` (ADR-0069), which the focus view weighs against the pane to offer Expand.
const scenes: Record<string, WidgetScene> = {}
const wides: Record<string, WidgetWide> = {}
for (const id of widgets) {
  const url = pathToFileURL(join(pluginsDir, id, 'manifest.ts')).href
  const { manifest } = (await import(url)) as {
    manifest: { scene?: SceneDeclaration; sizes?: { wide: WidgetWide } }
  }
  scenes[id] = sceneOf(manifest.scene, true)
  if (manifest.sizes !== undefined) wides[id] = manifest.sizes.wide
}
// Every host a portal declares in `browserHosts`: the extension's optional host permissions. And
// every one it reads drawn (`browserDrawnHosts`, ADR-0052): the sites the extension's drawn
// switch is offered for, and with any at all, `scripting` as an optional permission.
// And every one it clicks and types on (`browserActHosts`, ADR-0054): the sites the third
// switch is offered for.
const hosts = new Set<string>()
const drawnHosts = new Set<string>()
const actHosts = new Set<string>()
for (const id of await findPlugins(pluginsDir)) {
  const url = pathToFileURL(join(pluginsDir, id, 'manifest.ts')).href
  const { manifest } = (await import(url)) as {
    manifest: {
      browserHosts?: readonly string[]
      browserDrawnHosts?: readonly string[]
      browserActHosts?: readonly string[]
    }
  }
  for (const h of manifest.browserHosts ?? []) hosts.add(h)
  for (const h of manifest.browserDrawnHosts ?? []) drawnHosts.add(h)
  for (const h of manifest.browserActHosts ?? []) actHosts.add(h)
}
// The data catalog's page (#106): core's entries, then each portal's `knows.data`, laid out by
// prettier as `pnpm format:check` wants it.
const sections: CatalogSection[] = []
for (const id of await findPlugins(pluginsDir)) {
  const url = pathToFileURL(join(pluginsDir, id, 'manifest.ts')).href
  const { manifest } = (await import(url)) as {
    manifest: { name: string; master?: { knows?: { data?: CatalogSection['entries'] } } }
  }
  sections.push({ id, name: manifest.name, entries: manifest.master?.knows?.data ?? [] })
}
const catalogPath = join(root, DATA_CATALOG_DOC)
const catalogDoc = await format(renderDataCatalog(CORE_DATA, sections), {
  ...(await resolveConfig(catalogPath)),
  filepath: catalogPath,
})
const files = [
  { path: PLUGINS_MODULE, expected: renderPluginsModule(await findPlugins(pluginsDir), widgets) },
  { path: WIDGETS_MODULE, expected: renderWidgetsModule(widgets, scenes, wides) },
  { path: HOSTS_MODULE, expected: renderHostsModule([...hosts], [...drawnHosts], [...actHosts]) },
  { path: DATA_CATALOG_DOC, expected: catalogDoc },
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
