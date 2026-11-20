// `pnpm lint`: ESLint with type-aware rules and no warnings allowed. Each tsconfig is a TypeScript
// program that stays in memory for the whole run, and every plugin brings three of them, so one
// process for the whole repo outgrew even an 8 GB heap at its eleventh plugin (#200). The plugins
// are linted a few at a time, each batch in a process of its own, and everything else in one
// more. Options are passed on to every run (`pnpm lint --fix`); given files or folders
// (`pnpm lint plugins/hue`), it lints just those, in one run. `--part 2/4` does every fourth run,
// starting with the second: CI lints the parts side by side, and parts 1/n to n/n together are
// every run (#273).
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('..', import.meta.url))
const PLUGINS_PER_RUN = 4

const args = process.argv.slice(2)
let part = 1
let parts = 1
const partAt = args.indexOf('--part')
if (partAt !== -1) {
  const match = /^(\d+)\/(\d+)$/.exec(args[partAt + 1] ?? '')
  if (!match || Number(match[1]) < 1 || Number(match[1]) > Number(match[2])) {
    console.error('--part takes k/n, with 1 <= k <= n')
    process.exit(2)
  }
  part = Number(match[1])
  parts = Number(match[2])
  args.splice(partAt, 2)
}
/** An argument that names a file or folder, not an option or an option's value. */
const isPath = (arg: string) => !arg.startsWith('-') && existsSync(resolve(repo, arg))

const runs: string[][] = []
if (args.some(isPath)) runs.push(args)
else {
  const plugins = readdirSync(join(repo, 'plugins'), { withFileTypes: true })
    // A retired plugin's folder can outlive it with only its ignored node_modules (a CI
    // runner's workspace after #939): ESLint refuses a path whose files are all ignored.
    .filter((e) => e.isDirectory() && existsSync(join(repo, 'plugins', e.name, 'package.json')))
    .map((e) => `plugins/${e.name}`)
    .sort()
  runs.push([...args, '--ignore-pattern', 'plugins/**', '.'])
  for (let i = 0; i < plugins.length; i += PLUGINS_PER_RUN) {
    runs.push([...args, ...plugins.slice(i, i + PLUGINS_PER_RUN)])
  }
}

let failed = false
for (const run of runs.filter((_, i) => i % parts === part - 1)) {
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
