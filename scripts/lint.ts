// `pnpm lint`: ESLint with type-aware rules and no warnings allowed. Each tsconfig is a TypeScript
// program that stays in memory for the whole run, and every plugin brings three of them, so one
// process for the whole repo outgrew even an 8 GB heap at its eleventh plugin (#200). The plugins
// are linted a few at a time, each batch in a process of its own, and everything else in one
// more. Arguments are passed on to every run (`pnpm lint --fix`).
import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('..', import.meta.url))
const PLUGINS_PER_RUN = 4

const plugins = readdirSync(`${repo}plugins`, { withFileTypes: true })
  .filter((e) => e.isDirectory())
  .map((e) => `plugins/${e.name}`)
  .sort()
const runs: string[][] = [['--ignore-pattern', 'plugins/**', '.']]
for (let i = 0; i < plugins.length; i += PLUGINS_PER_RUN) {
  runs.push(plugins.slice(i, i + PLUGINS_PER_RUN))
}

let failed = false
for (const files of runs) {
  const eslint = [
    '--max-old-space-size=8192',
    'node_modules/eslint/bin/eslint.js',
    '--max-warnings',
    '0',
    ...process.argv.slice(2),
    ...files,
  ]
  const r = spawnSync(process.execPath, eslint, { cwd: repo, stdio: 'inherit' })
  if (r.status !== 0) failed = true
}
process.exit(failed ? 1 : 0)
