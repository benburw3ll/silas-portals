// `pnpm new:plugin <id> [--name "Name"] [--family glass|panel] [--description "..."]`
// Scaffolds plugins/<id>/, links it into the workspace and updates the plugin lists. The
// create-plugin skill (.claude/skills/create-plugin) says what to do next.
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { scaffoldPlugin, ScaffoldError } from './lib/scaffold.ts'

const repo = fileURLToPath(new URL('..', import.meta.url))
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    name: { type: 'string' },
    family: { type: 'string', default: 'glass' },
    description: { type: 'string' },
    'no-install': { type: 'boolean', default: false },
  },
})

const [id] = positionals
if (id === undefined || positionals.length > 1) {
  console.error(
    'Usage: pnpm new:plugin <id> [--name "Name"] [--family glass|panel] [--description "..."]',
  )
  process.exit(2)
}
if (values.family !== 'glass' && values.family !== 'panel') {
  console.error('--family must be glass or panel')
  process.exit(2)
}

let files: string[]
try {
  files = await scaffoldPlugin(`${repo}plugins`, {
    id,
    family: values.family,
    ...(values.name === undefined ? {} : { name: values.name }),
    ...(values.description === undefined ? {} : { description: values.description }),
  })
} catch (err) {
  if (!(err instanceof ScaffoldError)) throw err
  console.error(err.message)
  process.exit(1)
}
console.log(files.map((f) => `  plugins/${f}`).join('\n'))

const run = (cmd: string, args: string[], shell = false) => {
  const r = spawnSync(cmd, args, { cwd: repo, stdio: 'inherit', shell })
  if (r.status !== 0) process.exit(r.status ?? 1)
}
// pnpm is a .cmd on Windows, which needs a shell; node.exe doesn't (and its path has a space).
if (!values['no-install']) run('pnpm', ['install'], process.platform === 'win32')
run(process.execPath, ['scripts/gen-plugins.ts'])
console.log(
  `\nplugins/${id} is ready. Next: fill in contract.ts, then server/, ui/ and test/, and run pnpm check.`,
)
