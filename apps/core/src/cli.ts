// The command line, configured from the same environment as core: `node src/cli.ts <command>`
// in dev, `node dist/cli.mjs <command>` from a bundle.
import { formatUsd } from './ai/budget.ts'
import { ConfigError, loadConfig } from './config.ts'
import { importLedger } from './ops/ai.ts'
import { formatAlert, listAlerts, parseOption, setAlert } from './ops/alerts.ts'
import { importAssistant } from './ops/assistant.ts'
import { CliError } from './ops/database.ts'
import { doctor, type CheckLevel } from './ops/doctor.ts'
import { importLayout, listLayout } from './ops/layout.ts'
import { exportPlugin, listPlugins, setPluginMode, type PluginRow } from './ops/plugins.ts'
import { exportRingToken, importSecrets, listSecrets } from './ops/secrets.ts'
import { RING_TOKEN_SECRET, type ExportStatus } from './secrets/import-legacy.ts'
import {
  importTelegram,
  setTelegramMode,
  telegramStatus,
  type TelegramReport,
} from './ops/telegram.ts'

const USAGE = `Usage: cli <command>

  doctor                               Check the data home, database, keys, secrets, profile,
                                       AI spend, the running core and v0.1. Exits 1 on a failure.
  secrets list                         Names of the stored secrets (never their values).
  secrets import-legacy [--overwrite] [--with-telegram] [--with-whoop-tokens] [--with-ring-token]
                                       Copy v0.1's Claude, Hue and WHOOP client secrets and the dev
                                       bot's token. Only at their cutovers: the live bot's token
                                       (--with-telegram) and WHOOP's rotating tokens
                                       (--with-whoop-tokens: needs v0.1's WHOOP widget stopped,
                                       and renames v0.1's file to .migrated). Ring's the same way
                                       (--with-ring-token: needs v0.1's ring and ringserver
                                       stopped).
  secrets export-legacy --ring-token   Ring's rollback: write core's Ring token back to v0.1's
                                       secrets\\ring-token.json. First "plugins mode ring shadow"
                                       and restart the shell, so core holds no Ring client; then
                                       start v0.1's ringserver and ring widget.
  plugins list                         Each plugin, the v0.1 widget it replaces and its mode.
  plugins mode <id> shadow|write       Cut a plugin over from v0.1 (write) or roll it back
                                       (shadow), then restart the shell (ADR-0012).
  plugins export <id> <folder>         Write a cut-over plugin's data into <folder>\\<name>\\ in
                                       v0.1's formats, once: the first step of a rollback.
  layout list                          Each widget's lock and saved places.
  layout import-legacy <widget>...     Bring widgets' places and locks over from v0.1 (at their
                                       cutover), then restart the shell.
  assistant import-legacy [--overwrite]
                                       Copy v0.1's bot rules, tool switches and limits into the
                                       assistant (once by itself; --overwrite at the Telegram
                                       cutover), then restart the shell.
  alerts list                          Each alert: on or off, its options, and how many are active.
  alerts on|off <name>                 Switch an alert on or off; it applies at once.
  alerts set <name> <option>=<value>...
                                       Change an alert's options, such as hours=3.
  ai import-ledger <file>...           Add v0.1's AI cost logs (data\\ai-usage.jsonl and
                                       data\\xai-usage.jsonl) to core's ledger, so the caps keep
                                       counting them. Running it again adds nothing.
  telegram status                      Whether core runs the Telegram bot, and with which bot.
  telegram enable | disable            Switch core's bot on or off (restart the shell after).
                                       Enabling refuses while v0.1 may still poll the same bot.
  telegram import-legacy               Copy v0.1's chat and update offset (at the cutover).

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

  const showPlugin = (p: PluginRow) => {
    const replaces = p.replaces === null ? '' : `  replaces v0.1's ${p.replaces}`
    console.log(`${p.id.padEnd(12)} ${p.mode.padEnd(6)}${replaces}`)
    if (p.experimental !== null) console.log(`${''.padEnd(13)}experimental: ${p.experimental}`)
  }
  if (command === 'plugins' && sub === 'list' && rest.length === 0) {
    for (const p of await listPlugins(config)) showPlugin(p)
    return 0
  }
  const [id, mode, ...extra] = rest
  if (
    command === 'plugins' &&
    sub === 'mode' &&
    id !== undefined &&
    (mode === 'shadow' || mode === 'write') &&
    extra.length === 0
  ) {
    showPlugin(await setPluginMode(config, id, mode))
    console.log('\nRestart the shell for it to take effect.')
    return 0
  }

  if (
    command === 'plugins' &&
    sub === 'export' &&
    id !== undefined &&
    mode !== undefined &&
    extra.length === 0
  ) {
    for (const r of await exportPlugin(config, id, mode)) {
      console.log(`${r.file.padEnd(12)} ${r.results.join(' ')}`)
    }
    console.log(
      '\nWritten from the database. Folders are numbered from 0; "written" or "unchanged" is good.',
    )
    return 0
  }

  if (command === 'layout' && sub === 'import-legacy') {
    for (const r of await importLayout(config, rest)) {
      console.log(`${r.widget}  place: ${r.position}  lock: ${r.lock}`)
    }
    return 0
  }

  const overwrite = rest.length === 1 && rest[0] === '--overwrite'
  const flags = new Set(rest)
  const secretFlags = ['--overwrite', '--with-telegram', '--with-whoop-tokens', '--with-ring-token']
  if (
    command === 'secrets' &&
    sub === 'import-legacy' &&
    rest.every((f) => secretFlags.includes(f)) &&
    flags.size === rest.length
  ) {
    const opts = {
      overwrite: flags.has('--overwrite'),
      withTelegram: flags.has('--with-telegram'),
      withWhoopTokens: flags.has('--with-whoop-tokens'),
      withRingToken: flags.has('--with-ring-token'),
    }
    const rotating = new Set(['whoop.tokens', RING_TOKEN_SECRET])
    let refused = false
    for (const r of await importSecrets(config, opts)) {
      const note =
        r.status === 'running'
          ? r.name === RING_TOKEN_SECRET
            ? "; stop v0.1's ring and ringserver through its hub first"
            : "; stop v0.1's widget through its hub first"
          : rotating.has(r.name) && r.status === 'imported'
            ? "; v0.1's file renamed to .migrated"
            : ''
      refused ||= r.status === 'running'
      console.log(`${r.status.padEnd(8)}  ${r.name}  (from secrets\\${r.file}${note})`)
    }
    return refused ? 1 : 0
  }

  if (
    command === 'secrets' &&
    sub === 'export-legacy' &&
    rest.length === 1 &&
    rest[0] === '--ring-token'
  ) {
    const r = await exportRingToken(config)
    const notes: Record<ExportStatus, string> = {
      exported: "written for v0.1; now start v0.1's ringserver and ring widget through its hub",
      missing: 'core holds no Ring token',
      invalid: "core's Ring token has no refresh token",
      exists: 'v0.1 already has one, which was left alone',
      'write-mode':
        'Ring is in write mode: run "plugins mode ring shadow" and restart the shell first',
    }
    console.log(`${r.status.padEnd(10)}  ${r.name}  (to secrets\\${r.file}: ${notes[r.status]})`)
    return r.status === 'exported' ? 0 : 1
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

  if (command === 'alerts' && sub === 'list' && rest.length === 0) {
    const { telegram, alerts } = await listAlerts(config)
    if (alerts.length === 0) console.log('No alerts are defined.')
    for (const a of alerts) console.log(formatAlert(a).join('\n'))
    if (!telegram.on || !telegram.chatSet) {
      console.log("\nCore's Telegram bot is off or has no chat, so no alert can be sent yet.")
    }
    return 0
  }
  const [alertName, ...settings] = rest
  if (
    command === 'alerts' &&
    (sub === 'on' || sub === 'off') &&
    alertName !== undefined &&
    settings.length === 0
  ) {
    console.log(formatAlert(await setAlert(config, alertName, { on: sub === 'on' })).join('\n'))
    return 0
  }
  if (command === 'alerts' && sub === 'set' && alertName !== undefined && settings.length > 0) {
    const options = Object.fromEntries(settings.map(parseOption))
    console.log(formatAlert(await setAlert(config, alertName, { options })).join('\n'))
    return 0
  }

  if (command === 'telegram' && rest.length === 0) {
    const show = (r: TelegramReport) => {
      console.log(`mode     ${r.mode}`)
      console.log(`bot      ${r.key}${r.tokenStored ? '' : ' (no token stored)'}`)
      console.log(
        `chat     ${r.chatSet ? 'set' : 'none yet: send /start to the bot in a private chat'}`,
      )
    }
    if (sub === 'status') {
      show(await telegramStatus(config))
      return 0
    }
    if (sub === 'import-legacy') {
      const { result, report } = await importTelegram(config)
      console.log(`${result}  (from data\\hub\\config.json)`)
      show(report)
      return 0
    }
    if (sub === 'enable' || sub === 'disable') {
      show(await setTelegramMode(config, sub === 'enable' ? 'on' : 'off'))
      console.log('\nRestart the shell for it to take effect.')
      return 0
    }
  }

  if (command === 'ai' && sub === 'import-ledger' && rest.length > 0) {
    for (const r of await importLedger(config, rest)) {
      console.log(
        `${r.file}\n  imported ${String(r.imported)} (${formatUsd(r.usd)}), already there ` +
          `${String(r.already)}, core's own ${String(r.core)}, unreadable ${String(r.unreadable)}`,
      )
    }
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
