// `pnpm new:plugin <id> [--name "Name"] [--family glass|panel] [--description "..."]
//   [--command] [--alert] [--table] [--dev-only]`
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
    command: { type: 'boolean', default: false },
    alert: { type: 'boolean', default: false },
    table: { type: 'boolean', default: false },
    'dev-only': { type: 'boolean', default: false },
    'no-install': { type: 'boolean', default: false },
  },
})

const [id] = positionals
if (id === undefined || positionals.length > 1) {
  console.error(
    'Usage: pnpm new:plugin <id> [--name "Name"] [--family glass|panel] [--description "..."]\n' +
      '  [--command] [--alert] [--table] [--dev-only]',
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
    command: values.command,
    alert: values.alert,
    table: values.table,
    devOnly: values['dev-only'],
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
// A long id or name can push a template line past the print width.
run(process.execPath, [
  'node_modules/prettier/bin/prettier.cjs',
  '--write',
  '--log-level',
  'warn',
  `plugins/${id}`,
])
console.log(
  `\nplugins/${id} is ready. Next: the create-plugin skill (.claude/skills/create-plugin/SKILL.md),\n` +
    'from contract.ts and its tool descriptions to pnpm check and pnpm dev:chat.',
)
