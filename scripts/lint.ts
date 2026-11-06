// `pnpm lint`: ESLint with type-aware rules and no warnings allowed. Each tsconfig is a TypeScript
// program that stays in memory for the whole run, and every plugin brings three of them, so one
// process for the whole repo outgrew even an 8 GB heap at its eleventh plugin (#200). The plugins
// are linted a few at a time, each batch in a process of its own, and everything else in one
// more. Options are passed on to every run (`pnpm lint --fix`); given files or folders
// (`pnpm lint plugins/hue`), it lints just those, in one run.
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('..', import.meta.url))
const PLUGINS_PER_RUN = 4

const args = process.argv.slice(2)
/** An argument that names a file or folder, not an option or an option's value. */
const isPath = (arg: string) => !arg.startsWith('-') && existsSync(resolve(repo, arg))

const runs: string[][] = []
if (args.some(isPath)) runs.push(args)
else {
  const plugins = readdirSync(join(repo, 'plugins'), { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => `plugins/${e.name}`)
    .sort()
  runs.push([...args, '--ignore-pattern', 'plugins/**', '.'])
  for (let i = 0; i < plugins.length; i += PLUGINS_PER_RUN) {
    runs.push([...args, ...plugins.slice(i, i + PLUGINS_PER_RUN)])
  }
}

let failed = false
for (const run of runs) {
  const eslint = [
    '--max-old-space-size=8192',
    'node_modules/eslint/bin/eslint.js',
    '--max-warnings',
    '0',
    ...run,
  ]
  const r = spawnSync(process.execPath, eslint, { cwd: repo, stdio: 'inherit' })
  if (r.status !== 0) failed = true
}
process.exit(failed ? 1 : 0)
