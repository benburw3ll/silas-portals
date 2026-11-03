// The command line, configured from the same environment as core: `node src/cli.ts <command>`
// in dev, `node dist/cli.mjs <command>` from a bundle.
import { ConfigError, loadConfig } from './config.ts'
import { importAssistant } from './ops/assistant.ts'
import { CliError } from './ops/database.ts'
import { doctor, type CheckLevel } from './ops/doctor.ts'
import { importLayout, listLayout } from './ops/layout.ts'
import { importSecrets, listSecrets } from './ops/secrets.ts'

const USAGE = `Usage: cli <command>

  doctor                               Check the data home, database, keys, secrets, profile,
                                       AI spend, the running core and v0.1. Exits 1 on a failure.
  secrets list                         Names of the stored secrets (never their values).
  secrets import-legacy [--overwrite]  Copy v0.1's Claude, Telegram and Hue secrets.
  layout list                          Each widget's lock and saved places.
  layout import-legacy <widget>...     Bring widgets' places and locks over from v0.1 (at their
                                       cutover), then restart the shell.
  assistant import-legacy [--overwrite]
                                       Copy v0.1's bot rules, tool switches and limits into the
                                       assistant (once by itself; --overwrite at the Telegram
                                       cutover), then restart the shell.

The data home and the rest come from the same WIDGETBUTLER_* variables as core.`

const MARK: Record<CheckLevel, string> = { ok: '✓', warn: '!', fail: '✗' }

async function run(args: readonly string[]): Promise<number> {
  const [command, sub, ...rest] = args
  const config = loadConfig(process.env)

  if (command === 'doctor' && sub === undefined) {
    const checks = await doctor(config)
    const width = Math.max(...checks.map((c) => c.name.length))
    for (const c of checks) console.log(`${MARK[c.level]} ${c.name.padEnd(width)}  ${c.detail}`)
    const failed = checks.filter((c) => c.level === 'fail').length
    const warned = checks.filter((c) => c.level === 'warn').length
    console.log(
      failed + warned === 0
        ? '\nAll good.'
        : `\n${String(failed)} failed, ${String(warned)} warnings.`,
    )
    return failed > 0 ? 1 : 0
  }

  if (command === 'secrets' && sub === 'list' && rest.length === 0) {
    const secrets = await listSecrets(config)
    if (secrets.length === 0) console.log('No secrets stored.')
    for (const s of secrets) console.log(`${s.name}  (updated ${s.updatedAt})`)
    return 0
  }

  if (command === 'layout' && sub === 'list' && rest.length === 0) {
    const widgets = await listLayout(config)
    if (widgets.length === 0) console.log('No layout saved yet.')
    for (const w of widgets) {
      console.log(`${w.widget}  ${w.locked ? 'locked' : 'unlocked'}`)
      for (const p of w.positions) {
        console.log(`  ${p.setup}  ${p.monitor}  ${String(p.x)}, ${String(p.y)}  (${p.updatedAt})`)
      }
    }
    return 0
  }

  if (command === 'layout' && sub === 'import-legacy') {
    for (const r of await importLayout(config, rest)) {
      console.log(`${r.widget}  place: ${r.position}  lock: ${r.lock}`)
    }
    return 0
  }

  const overwrite = rest.length === 1 && rest[0] === '--overwrite'
  if (command === 'secrets' && sub === 'import-legacy' && (rest.length === 0 || overwrite)) {
    for (const r of await importSecrets(config, overwrite)) {
      console.log(`${r.status.padEnd(8)}  ${r.name}  (from secrets\\${r.file})`)
    }
    return 0
  }

  if (command === 'assistant' && sub === 'import-legacy' && (rest.length === 0 || overwrite)) {
    const result = await importAssistant(config, overwrite)
    console.log(
      result === 'already-saved'
        ? 'already-saved  (the assistant has settings; --overwrite replaces them with v0.1’s)'
        : `${result}  (from data\\hub\\bot.json)`,
    )
    return 0
  }

  console.error(USAGE)
  return 2
}

run(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code
  },
  (err: unknown) => {
    const expected = err instanceof ConfigError || err instanceof CliError
    console.error(expected ? err.message : err)
    process.exitCode = 1
  },
)
