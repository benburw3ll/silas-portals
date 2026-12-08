// pnpm check step: every plugins/<id>/ follows the plugin rules (see lib/check-plugins.ts), and
// core's and each plugin's migration snapshots form one chain.
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  checkDefinition,
  checkFiles,
  listensAcross,
  snapshotChainProblems,
} from './lib/check-plugins.ts'

const pluginsDir = fileURLToPath(new URL('../plugins/', import.meta.url))
const ids = (await readdir(pluginsDir, { withFileTypes: true }))
  .filter((e) => e.isDirectory())
  .map((e) => e.name)
  .sort()

/**
 * A folder holding nothing but node_modules is what a removed plugin leaves behind: git keeps
 * ignored files, and CI's kept workspace spares node_modules (docs/ci-runners.md). Not a plugin.
 */
const leftover = async (dir: string): Promise<boolean> =>
  (await readdir(dir)).every((name) => name === 'node_modules')

let failed = false
for (const id of ids) {
  const dir = join(pluginsDir, id)
  if (await leftover(dir)) continue
  const problems = [
    ...(await checkFiles(dir, id)),
    ...(await checkDefinition(dir, id)),
    ...(await snapshotChainProblems(join(dir, 'migrations'))),
  ]
  if (problems.length === 0) continue
  failed = true
  console.error([`plugins/${id}:`, ...problems.map((p) => `  - ${p}`)].join('\n'))
}
// Every plugin together: each `listens` topic is some plugin's event (ADR-0026), each `uses` name
// some plugin's action, and each `tabOf` a portal that is not a tab (ADR-0068).
for (const { plugin, problem, fatal } of await listensAcross(
  ids.map((id) => join(pluginsDir, id)),
)) {
  if (fatal) failed = true
  const line = `plugins/${plugin}: ${fatal ? '' : 'warning: '}${problem}`
  if (fatal) console.error(line)
  else console.warn(line)
}
const coreMigrations = fileURLToPath(new URL('../apps/core/migrations/core/', import.meta.url))
const coreProblems = await snapshotChainProblems(coreMigrations)
if (coreProblems.length > 0) {
  console.error(['apps/core/migrations/core:', ...coreProblems.map((p) => `  - ${p}`)].join('\n'))
  process.exit(1)
}
if (failed) {
  console.error('See .claude/skills/create-plugin/SKILL.md for what a plugin needs.')
  process.exit(1)
}
