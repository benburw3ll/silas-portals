// pnpm check step: every plugins/<id>/ follows the plugin rules (see lib/check-plugins.ts).
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkDefinition, checkFiles } from './lib/check-plugins.ts'

const pluginsDir = fileURLToPath(new URL('../plugins/', import.meta.url))
const ids = (await readdir(pluginsDir, { withFileTypes: true }))
  .filter((e) => e.isDirectory())
  .map((e) => e.name)
  .sort()

let failed = false
for (const id of ids) {
  const dir = join(pluginsDir, id)
  const problems = [...(await checkFiles(dir, id)), ...(await checkDefinition(dir, id))]
  if (problems.length === 0) continue
  failed = true
  console.error([`plugins/${id}:`, ...problems.map((p) => `  - ${p}`)].join('\n'))
}
if (failed) {
  console.error('See .claude/skills/create-plugin/SKILL.md for what a plugin needs.')
  process.exit(1)
}
