// The command line, configured from the same environment as core: `pnpm silas <command>` (or
// `node src/cli.ts <command>`) in dev, `node dist/cli.mjs <command>` from a bundle.
import { createInterface } from 'node:readline'
import { everyPortalLoad, formatToolLoad } from './assistant/budget.ts'
import { raisesCaps } from './ai/caps.ts'
import { ConfigError, loadConfig } from './config.ts'
import {
  formatCaps,
  formatSpend,
  formatVoice,
  setCaps,
  setVoice,
  showCaps,
  showSpend,
  showVoice,
} from './ops/ai.ts'
import {
  formatAlert,
  formatDelivery,
  listAlerts,
  parseAlertSettings,
  setAlert,
  setDelivery,
  showDelivery,
} from './ops/alerts.ts'
import { automationsCommand } from './ops/automations.ts'
import { briefPreview, briefRun, noticesList, quietCommand, reportSwitch } from './ops/coach.ts'
import { exportFindings, formatFinding, listFindings } from './ops/findings.ts'
import { exportMemory, forgetMemory, parseForgetArgs as parseMemoryForget } from './ops/memory.ts'
import {
  closeMark,
  forgetTurns,
  formatMark,
  formatTurn,
  listMarks,
  listTurns,
  parseForgetArgs,
  parseMarksArgs,
  parseTurnsArgs,
} from './ops/turns.ts'
import { formatMaster, listMasters, setMaster, showMaster } from './ops/masters.ts'
import {
  formatNudge,
  formatNudgeStat,
  listNudges,
  nudgeStatsCommand,
  releaseLocks,
  switchNudge,
} from './ops/nudges.ts'
import {
  backupFolder,
  backupNow,
  formatBackupList,
  formatRestore,
  parseRestoreArgs,
  restoreBackup,
  formatBackupRun,
  formatVerify,
  listBackups,
  verifyBackup,
} from './ops/backup.ts'
import { CliError } from './ops/database.ts'
import { checkRecoveryKey, exportRecoveryKey, importRecoveryKey } from './ops/recovery-key.ts'
import { backfillDaily, parseBackfillArgs } from './ops/daily.ts'
import { backfillTimeline, parseTimelineBackfillArgs } from './ops/timeline.ts'
import { doctor, execRunCommand, type CheckLevel } from './ops/doctor.ts'
import {
  devicesList,
  devicesPair,
  devicesRevoke,
  formatDevices,
  formatPairCode,
  formatScreens,
  screensOff,
  screensSet,
  screensStatus,
} from './ops/screens.ts'
import { dbStatsCommand, formatDbStats } from './ops/db-stats.ts'
import { installCommand } from './ops/install-run.ts'
import { keepPortal, listLayout, setScene, showScene } from './ops/layout.ts'
import { ScenePart } from './layout/settings.ts'
import {
  adoptLegacyHome,
  adoptLegacyHomeForCli,
  LegacyHomeError,
  legacyLines,
} from './ops/legacy-home.ts'
import { formatPlugin, listPlugins, pluginFolder, switchPlugins } from './ops/plugins.ts'
import { listSecrets, setSecret } from './ops/secrets.ts'
import {
  setTelegramMode,
  setTelegramProfile,
  telegramPair,
  telegramStatus,
  type TelegramReport,
} from './ops/telegram.ts'
import { PLUGINS } from './plugins/plugins.gen.ts'

const USAGE = `Usage: pnpm silas <command>   (node cli.mjs <command> from a bundle)

  doctor                               Check the data home, database, keys, secrets, profile,
                                       AI spend and the running core. Exits 1 on a failure.
  db stats                             The database's size: tables, rows and bytes per portal,
                                       largest first, and the totals. Read-only, safe while
                                       core runs.
  secrets list                         Names of the stored secrets (never their values).
  secrets set <name>                   Store a secret, such as anthropic.api-key or
                                       telegram.bot-token, read from stdin (never an argument),
                                       then restart the shell.
  backup now                           Back up now, encrypted: the database and the portals'
                                       files, in the backup folder (the data home's backups
                                       folder while none is set). Kept until deleted.
  backup list                          The snapshots in the backup folder and the data home:
                                       when, which kind, and whether each is whole.
  backup verify <snapshot>             Check one as a restore would, changing nothing: every
                                       chunk, the database, each file and the secrets.
  backup folder [<folder> | none]      Show or set the backup folder, a full path outside the
                                       data home (the owner's setting); none clears it.
  backup restore <snapshot> [--replace] [--partial]
                                       Put a snapshot back, with Silas Portals quit. A home with
                                       data needs --replace (a snapshot of it is made first);
                                       --partial allows missing files; --finish finishes one
                                       that was interrupted. Asks for the recovery key if needed.
  recovery-key export                  Show this home's recovery key, on a terminal only. Keep
                                       it in a password manager, never beside the backups.
  recovery-key check | import          Read a recovery key (typed unseen, or piped) and say if
                                       it is this home's, or put it back in the keyring.
  plugins list                         Each portal: on or off in this home, dev only, and
                                       whether it's experimental.
  plugins enable | disable <id>...     Switch portals on or off for this home. Their data stays.
                                       A running core restarts by itself a few seconds later to
                                       apply it; core's own (assistant, telegram) stay on.
  plugins folder <id> [<folder> | --clear]
                                       Show, set or clear a portal's own folder (ADR-0041), a
                                       full path outside the data home that must exist: the
                                       portal writes plain copies there (Photos: each photo).
  layout list                          Each portal with a widget.
  layout scene show                    The desktop scene's settings: the gate's monitor, the
                                       portal order, slots, focus and kept bodies.
  layout scene set <part> <json>       Change one part (gate, belt, slots or focus), such as
                                       focus '{"open":"hover"}'; a value out of bounds is
                                       refused and nothing is saved.
  layout keep | unkeep <portal>        Keep a portal's body open beside the console, or let it
                                       go (six at most).
  alerts list                          Each alert: on or off, its options, and how many are active.
  alerts on|off <name>                 Switch an alert on or off; it applies at once.
  alerts remove|restore <name>         Take a portal's alert off the hub's Alerts page, so it
                                       never sends, or bring it back as it was.
  alerts set <name> <option>=<value>...
                                       Change an alert's options, such as hours=3.
  alerts delivery [<setting>=<value>...]
                                       Show or change, for every alert: perHour=<n> or none
                                       (the rest go in one summary), expiry=<minutes> for a
                                       failed alert's one retry (30).
  automations list | on <id> | off <id> | set <id> <param>=<value>...
                                       Each automation; switch one, or set its params (#109).
  automations dry-run <id> [<payload json>]
                                       What would happen if its trigger came now; calls nothing.
  masters list                         Each portal master: goals set, ask and never actions.
  masters show <id>                    One master's wants, may per action and nudges.
  masters set <id> <key>=<value>...    Change them: want.<field>=, may.<action>=auto|ask|never|default,
                                       nudge.<name>=on|off, nudge.<name>.lock=on|off,
                                       nudge.<name>.room=<room id>|none, memory=on|off|default.
  nudges list                          Each nudge: its switch, its lock and room, its next start.
  nudges on|off <name>                 Switch a nudge on or off (its lights still need may auto).
  nudges release                       End every lock and put the rooms back: the nudge settings'
                                       unlockAllAction (hue.unlockAll). Prints how many it ended.
  nudges stats [--from YYYY-MM-DD] [--to YYYY-MM-DD]
                                       Each tracked nudge's outcomes, held days, time to act and
                                       locked time, from its tracked runs (the last 30 days).
  findings list                        The findings saved from the hotkey or Telegram, newest
                                       first: id, time, where from and the first 60 characters.
  findings export <folder>             Write them as findings-<date>.md, with the captures in
                                       captures\\, into a folder you name outside the data home.
                                       Deletes nothing.
  memory export <file>                 Write every memory fact Silas keeps, with all its fields,
                                       as JSON to a file you name outside the data home.
  memory forget --all [--portal <id>]  Delete every memory fact, or one portal's (general for
                                       the ones under none), after you type "forget" to confirm.
  daily backfill [--days N]            Build the daily summary for the N days before today
                                       (30 by default) from the portals' own data, each
                                       day replacing its row. Safe while core runs.
  timeline backfill <id> [--from YYYY-MM-DD] [--to YYYY-MM-DD]
                                       Rewrite a portal's timeline rows from its own data, for
                                       the days in the range (all its days by default), each
                                       day replacing its rows. Safe while core runs.
  coach quiet [on|off]                 The quiet check (off by default): with it on, a portal
                                       used most days that goes quiet gets one question.
  coach on [--day sun] [--at 18:00]    Switch the weekly report on, at a day and a time.
  coach off                            Switch the weekly report off.
  coach preview                        Print the weekly report as it would go now. Sends and
                                       files nothing. One AI call, or plain sentences.
  coach run                            Send the weekly report now, whatever its day, time or
                                       switch: Telegram and the desktop chat. One AI call,
                                       or plain sentences.
  coach notices                        What Silas noticed by himself, looked for now. No AI.
  ai caps                              The home's AI caps: daily, monthly, total, per caller
                                       and the warning percent.
  ai caps set <cap>=<value>...         Change them: daily=, monthly=, total= (or total=none),
                                       caller=, warn= (a percent). A running core uses them
                                       for its next call. The daily cap can't pass the monthly.
  ai spend [YYYY-MM]                   A month's AI spend by caller and feature (this month by
                                       default), most first. Read-only, safe while core runs.
  ai voice                             Voice notes: the transcriber (off by default), the
                                       language, the longest note, its key, and the steps.
  ai voice set <field>=<value>...      Change them: transcriber=off|groq, language=auto|<xx>,
                                       max-seconds=5..300. Turning groq on needs its key stored.
  assistant tools                      Each portal's tools for Silas (count and characters),
                                       largest first, then the every-portal total against its
                                       budget (ADR-0058). Reads the code only: no core, no AI.
  assistant turns [--since 7d|<day>] [--chat <id>] [--stop <stop>] [--held <answer>]
                  [--marked] [--limit 50] [--json]
                                       Every Silas turn kept (ADR-0065), newest first: a header
                                       line, the words, the answer and what ran. --held: run,
                                       cancel, saved or plan-cancelled (#1200); --marked: only
                                       turns with a mark (#1201). Read-only.
  assistant turns forget --before <day> | --all
                                       Delete the turns of the days before <day>, or every one,
                                       and print how many. Chat memory stays.
  assistant marks [--open] [--days N]  Turns core marked as looking wrong, with no AI (#1201):
                                       each mark with its turn's door, time, words, answer and
                                       what ran. Read-only.
  assistant marks done <id> fixed|filed|fine [<ref>]
                                       The owner closes a mark, with an issue or PR as <ref>.
  telegram status                      Whether core runs the Telegram bot, and with which bot.
  telegram enable | disable            Switch core's bot on or off (restart the shell after).
                                       Enabling needs the bot's token stored.
  telegram profile                     Set the bot's name, descriptions and command menu from
                                       the assistant's settings (its name is Silas by default).
  telegram pair                        Where to make the one-time code a private /start needs
                                       while no chat is set: the hub's Pair a chat button.
  screens status                       The screens listener (#75): the hub's private name and
                                       its loopback port, or off (docs/setup/private-network.md).
  screens set [--host <name>] [--port <n>]
                                       Let paired devices reach the hub over the private network:
                                       the name (from Tailscale when left out) and the port
                                       (47100 by default). Restart the shell after.
  screens off                          Close the screens listener at core's next start.
  devices pair <name> [--portals <id,id>]
                                       A one-time code (5 minutes) and its link for a new device;
                                       with --portals, only those portals (and the layout).
  devices list                         The paired devices: state, paired, last used.
  devices revoke <id>                  Revoke a device and its window tokens; a running core
                                       drops them within seconds.
  install [--rollback] [--force]       Install the staged build this CLI runs from (its
                                       install.cmd runs this): back up the database, ask the app
                                       to quit, swap the folders, start it and check it. A build
                                       that isn't healthy is swapped back. --rollback puts the
                                       previous install back; --force ends an app that won't
                                       quit. Also --stage, --to and --home <folder>, and
                                       --wait <seconds> (docs/install.md).

The data home and the rest come from the same SILAS_* variables as core.`

const MARK: Record<CheckLevel, string> = { ok: '✓', warn: '!', fail: '✗' }

async function run(args: readonly string[]): Promise<number> {
  const [command, sub, ...rest] = args
  // Before anything opens the home: it takes its own flags, and the staged build it runs from
  // may be newer than the database.
  if (command === 'install') return installCommand(args.slice(1), process.env)
  const config = loadConfig(process.env)
  // A home from before the rename (ADR-0018) is adopted before any command opens it.
  // The recovery commands are how the owner repairs a damaged home or a lost keyring entry (#71,
  // #272): they adopt only the files, never open the live database for the key step (it may be
  // the damaged thing they repair), get past a step that refuses, and prove the key themselves.
  const recovering = command === 'recovery-key' || (command === 'backup' && sub === 'restore')
  try {
    const lines = recovering
      ? legacyLines(adoptLegacyHome(config.home, config.localAppData), null)
      : await adoptLegacyHomeForCli(config)
    for (const line of lines) console.error(line.msg)
  } catch (err) {
    if (!(recovering && err instanceof LegacyHomeError)) throw err
  }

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

  if (command === 'db' && sub === 'stats' && rest.length === 0) {
    console.log(formatDbStats(await dbStatsCommand(config)).join('\n'))
    return 0
  }

  if (command === 'secrets' && sub === 'list' && rest.length === 0) {
    const secrets = await listSecrets(config)
    if (secrets.length === 0) console.log('No secrets stored.')
    for (const s of secrets) console.log(`${s.name}  (updated ${s.updatedAt})`)
    return 0
  }

  if (command === 'secrets' && sub === 'set' && rest.length === 1 && rest[0] !== undefined) {
    const s = await setSecret(config, rest[0], await readStdin())
    console.log(`${s.name}  stored (updated ${s.updatedAt}); restart the shell to use it.`)
    return 0
  }

  if (command === 'backup' && sub === 'now' && rest.length === 0) {
    const run = await backupNow(config)
    console.log(formatBackupRun(run).join('\n'))
    return run.fellBack === null ? 0 : 1
  }
  if (command === 'backup' && sub === 'list' && rest.length === 0) {
    console.log(formatBackupList(await listBackups(config)).join('\n'))
    return 0
  }
  if (command === 'backup' && sub === 'verify' && rest.length === 1 && rest[0] !== undefined) {
    const report = await verifyBackup(config, rest[0])
    console.log(formatVerify(report).join('\n'))
    return report.missing.length + report.bad.length === 0 ? 0 : 1
  }
  if (command === 'backup' && sub === 'folder' && rest.length <= 1) {
    const folder = await backupFolder(config, rest[0])
    console.log(
      folder === null
        ? "No backup folder: backups stay in the data home's backups folder, on this disk."
        : `Backup folder: ${folder}`,
    )
    return 0
  }

  if (command === 'backup' && sub === 'restore') {
    const report = await restoreBackup(config, parseRestoreArgs(rest), () =>
      readSecretLine('This snapshot needs its recovery key. Paste it (it is not shown): '),
    )
    console.log(formatRestore(report).join('\n'))
    return 0
  }
  if (command === 'recovery-key' && sub === 'export' && rest.length === 0) {
    const text = await exportRecoveryKey(config, process.stdout.isTTY)
    console.log(
      [
        'This is the recovery key for this data home. With it and a backup, anyone can read',
        'everything in the backup, stored tokens included; without it, nobody can, you neither.',
        'Keep it in a password manager, or printed and put away from this PC. Never in the backup',
        'folder, and never as a plain file in the same cloud account. Then clear this window, and',
        'test the copy you kept with "cli recovery-key check": "cli doctor" warns until one passes.',
        '',
        `  ${text}`,
        '',
      ].join('\n'),
    )
    return 0
  }
  if (command === 'recovery-key' && (sub === 'check' || sub === 'import') && rest.length === 0) {
    const text = await readSecretLine('Recovery key (it is not shown): ')
    if (sub === 'check') {
      const r = await checkRecoveryKey(config, text)
      const yes = r.home === r.keyId
      console.log(
        yes
          ? `It is this home's recovery key (key id ${r.keyId}).` +
              (r.recorded
                ? ' Recorded: "cli doctor" shows the recovery key as checked.'
                : ' The check couldn\'t be recorded in the database, so "cli doctor" still warns.')
          : `It is not this home's recovery key: it is key id ${r.keyId}, this home's is ${r.home ?? 'unknown'}.`,
      )
      return yes ? 0 : 1
    }
    const r = await importRecoveryKey(config, text)
    console.log(
      `Key id ${r.keyId} is this home's master key in the keyring.` +
        (r.previous === null ? '' : ` The key it replaced is kept under key id ${r.previous}.`) +
        ' Restart Silas Portals.',
    )
    return 0
  }

  if (command === 'layout' && sub === 'list' && rest.length === 0) {
    const portals = await listLayout(config)
    if (portals.length === 0) console.log('No portal with a widget is on.')
    for (const id of portals) console.log(id)
    return 0
  }

  if (command === 'layout' && sub === 'scene' && rest[0] === 'show' && rest.length === 1) {
    console.log(JSON.stringify(await showScene(config), null, 2))
    return 0
  }
  if (command === 'layout' && sub === 'scene' && rest[0] === 'set' && rest.length === 3) {
    const part = ScenePart.safeParse(rest[1])
    if (!part.success) {
      console.error(`Not a scene part: use one of ${ScenePart.options.join(', ')}.`)
      return 1
    }
    let body: unknown
    try {
      body = JSON.parse(rest[2] ?? '')
    } catch {
      console.error('The value is not JSON, such as \'{"open":"hover"}\'.')
      return 1
    }
    const saved = await setScene(config, part.data, body)
    console.log(JSON.stringify({ [part.data]: saved }, null, 2))
    return 0
  }
  if (command === 'layout' && (sub === 'keep' || sub === 'unkeep') && rest.length === 1) {
    const ids = await keepPortal(config, rest[0] ?? '', sub === 'keep')
    console.log(`Kept open beside the console: ${ids.length > 0 ? ids.join(', ') : 'none'}.`)
    return 0
  }

  if (command === 'plugins' && sub === 'list' && rest.length === 0) {
    for (const p of await listPlugins(config)) console.log(formatPlugin(p).join('\n'))
    return 0
  }
  if (command === 'plugins' && sub === 'folder' && (rest.length === 1 || rest.length === 2)) {
    const id = rest[0] ?? ''
    const folder = await pluginFolder(config, id, rest[1])
    console.log(
      folder === null
        ? `No folder for ${id}: its copies stay in the data home.`
        : `${id}'s folder: ${folder}`,
    )
    return 0
  }
  if (command === 'plugins' && (sub === 'enable' || sub === 'disable') && rest.length > 0) {
    // Each id is checked before any is switched, so a typo switches none.
    const states = await switchPlugins(config, rest, sub === 'enable')
    for (const p of states) console.log(formatPlugin(p).join('\n'))
    console.log(
      '\nA running core restarts by itself in a few seconds to apply it, and the ' +
        "desktop's windows reconnect. A stopped one applies it when it next starts.",
    )
    return 0
  }

  if (command === 'alerts' && sub === 'delivery') {
    const d = rest.length === 0 ? await showDelivery(config) : await setDelivery(config, rest)
    console.log(formatDelivery(d).join('\n'))
    return 0
  }
  if (command === 'alerts' && sub === 'list' && rest.length === 0) {
    const { telegram, delivery, alerts } = await listAlerts(config)
    console.log(`${formatDelivery(delivery).join('\n')}\n`)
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
  if (
    command === 'alerts' &&
    (sub === 'remove' || sub === 'restore') &&
    alertName !== undefined &&
    settings.length === 0
  ) {
    const patch = { removed: sub === 'remove' }
    console.log(formatAlert(await setAlert(config, alertName, patch)).join('\n'))
    return 0
  }
  if (command === 'alerts' && sub === 'set' && alertName !== undefined && settings.length > 0) {
    const patch = parseAlertSettings(settings)
    console.log(formatAlert(await setAlert(config, alertName, patch)).join('\n'))
    return 0
  }

  if (command === 'automations') return await automationsCommand(config, sub, rest)
  if (command === 'findings' && sub === 'list' && rest.length === 0) {
    const { findings, timeZone } = await listFindings(config)
    if (findings.length === 0) console.log('No findings yet.')
    for (const f of findings) console.log(formatFinding(f, timeZone))
    return 0
  }
  if (command === 'findings' && sub === 'export' && rest.length === 1 && rest[0] !== undefined) {
    const r = await exportFindings(config, rest[0])
    const lost = r.missing === 0 ? '' : `; ${String(r.missing)} captures were missing`
    console.log(
      `${String(r.findings)} findings and ${String(r.captures)} captures written to ${r.file}${lost}`,
    )
    return 0
  }
  if (command === 'memory' && sub === 'export' && rest.length === 1 && rest[0] !== undefined) {
    const r = await exportMemory(config, rest[0])
    console.log(
      `${String(r.count)} memory ${r.count === 1 ? 'fact' : 'facts'} written to ${r.file}`,
    )
    return 0
  }
  if (command === 'memory' && sub === 'forget') {
    const forgot = await forgetMemory(config, parseMemoryForget(rest), readLine)
    if (forgot === null) {
      console.log('Nothing forgotten.')
      return 1
    }
    console.log(`Forgot ${String(forgot)} memory ${forgot === 1 ? 'fact' : 'facts'}.`)
    return 0
  }
  if (command === 'nudges' && sub === 'list' && rest.length === 0) {
    const views = await listNudges(config)
    if (views.length === 0) console.log('No portal has a nudge.')
    for (const v of views) console.log(formatNudge(v))
    return 0
  }
  if (command === 'nudges' && sub === 'release' && rest.length === 0) {
    const { action, released } = await releaseLocks(config)
    console.log(`${action}: ${String(released)} ${released === 1 ? 'lock' : 'locks'} released`)
    return 0
  }
  if (command === 'nudges' && sub === 'stats') {
    const { nudges } = await nudgeStatsCommand(config, rest)
    if (nudges.length === 0) console.log('No tracked nudge ran in those days.')
    for (const s of nudges) console.log(formatNudgeStat(s).join('\n'))
    return 0
  }
  const [nudgeName] = rest
  if (
    command === 'nudges' &&
    (sub === 'on' || sub === 'off') &&
    nudgeName !== undefined &&
    rest.length === 1
  ) {
    await switchNudge(config, nudgeName, sub === 'on')
    console.log(`${nudgeName}=${sub}`)
    return 0
  }
  if (command === 'masters' && sub === 'list' && rest.length === 0) {
    const masters = await listMasters(config)
    if (masters.length === 0) console.log('No portal has a master.')
    for (const m of masters) console.log(formatMaster(m).join('\n'))
    return 0
  }
  if (command === 'masters' && sub === 'show' && rest.length === 1 && rest[0] !== undefined) {
    console.log(formatMaster(await showMaster(config, rest[0]), true).join('\n'))
    return 0
  }
  const [masterId, ...changes] = rest
  if (command === 'masters' && sub === 'set' && masterId !== undefined && changes.length > 0) {
    console.log(formatMaster(await setMaster(config, masterId, changes), true).join('\n'))
    return 0
  }

  if (command === 'daily' && sub === 'backfill') {
    const days = await backfillDaily(config, parseBackfillArgs(rest))
    console.log(`Built ${String(days.length)} days, ${days[0] ?? ''} to ${days.at(-1) ?? ''}.`)
    return 0
  }

  if (command === 'timeline' && sub === 'backfill') {
    const { id, range } = parseTimelineBackfillArgs(rest)
    const held = await backfillTimeline(config, id, range)
    console.log(
      `Rewrote ${id}'s timeline: ${String(held.metrics)} metric rows and ` +
        `${String(held.events)} events.`,
    )
    return 0
  }

  if (command === 'screens' && sub === 'status' && rest.length === 0) {
    console.log(formatScreens(screensStatus(config)).join('\n'))
    return 0
  }
  if (command === 'screens' && sub === 'set') {
    console.log(formatScreens(await screensSet(config, rest, execRunCommand)).join('\n'))
    return 0
  }
  if (command === 'screens' && sub === 'off' && rest.length === 0) {
    console.log(formatScreens(screensOff(config)).join('\n'))
    return 0
  }
  if (command === 'devices' && sub === 'pair' && rest.length >= 1) {
    // `--portals <id,id>`: only those portals, and the layout (#75).
    const at = rest.indexOf('--portals')
    const list = at === -1 ? undefined : rest[at + 1]
    if (at !== -1 && list === undefined)
      throw new CliError('Name the portals after --portals: a,b.')
    const name = (at === -1 ? rest : [...rest.slice(0, at), ...rest.slice(at + 2)]).join(' ')
    if (name.trim() === '') throw new CliError('Name the device: devices pair <name>.')
    console.log(formatPairCode(await devicesPair(config, name, list?.split(','))).join('\n'))
    return 0
  }
  if (command === 'devices' && sub === 'list' && rest.length === 0) {
    console.log(formatDevices(await devicesList(config)).join('\n'))
    return 0
  }
  if (command === 'devices' && sub === 'revoke' && rest.length === 1 && rest[0] !== undefined) {
    const gone = await devicesRevoke(config, rest[0])
    console.log(gone ? 'Revoked, with its window tokens.' : `No paired device ${rest[0]}.`)
    return gone ? 0 : 1
  }

  if (command === 'telegram' && rest.length === 0) {
    const show = (r: TelegramReport) => {
      console.log(`mode     ${r.mode}`)
      console.log(`bot      ${r.key}${r.tokenStored ? '' : ' (no token stored)'}`)
      console.log(
        `chat     ${r.chatSet ? 'set' : 'none yet: make a code with Pair a chat in the hub, then send /start <code> to the bot'}`,
      )
    }
    if (sub === 'status') {
      const r = await telegramStatus(config)
      show(r)
      if (r.live !== null) {
        const label = (r.live.from === 'core' ? 'poller' : 'token').padEnd(9)
        console.log(`${label}${MARK[r.live.level]} ${r.live.detail}`)
      }
      return r.live?.level === 'fail' ? 1 : 0
    }
    if (sub === 'enable' || sub === 'disable') {
      show(await setTelegramMode(config, sub === 'enable' ? 'on' : 'off'))
      console.log('\nRestart the shell for it to take effect.')
      return 0
    }
    if (sub === 'profile') {
      const p = await setTelegramProfile(config)
      console.log(`name         ${p.name}`)
      console.log(`short        ${p.shortDescription}`)
      console.log(`description  ${p.description}`)
      console.log(`commands     ${p.commands.map((c) => '/' + c.command).join(' ')}`)
      return 0
    }
    if (sub === 'pair') {
      // Where to make the code (#297); a CliError when no core runs or a chat is set.
      console.log(await telegramPair(config))
      return 0
    }
  }

  if (command === 'coach' && sub === 'quiet') {
    console.log(await quietCommand(config, rest))
    return 0
  }

  if (command === 'coach' && (sub === 'on' || sub === 'off')) {
    console.log(await reportSwitch(config, sub === 'on', rest))
    return 0
  }

  if (command === 'coach' && rest.length === 0) {
    // A Map: "constructor" or "toString" would find the object's own methods.
    const show = new Map([
      ['run', briefRun],
      ['preview', briefPreview],
      ['notices', noticesList],
    ]).get(sub ?? '')
    if (show !== undefined) {
      console.log(await show(config))
      return 0
    }
  }

  if (command === 'ai' && sub === 'caps' && rest.length === 0) {
    console.log(formatCaps(await showCaps(config)).join('\n'))
    return 0
  }
  if (command === 'ai' && sub === 'caps' && rest[0] === 'set' && rest.length > 1) {
    const { before, after } = await setCaps(config, rest.slice(1))
    const was = formatCaps(before)
    for (const [i, line] of formatCaps(after).entries()) {
      // "monthly  $20.00   (was $15.00)"
      const old = (was[i] ?? '').replace(/^\S+\s+/, '')
      console.log(line === was[i] ? line : `${line}   (was ${old})`)
    }
    if (raisesCaps(before, after)) console.log('\nA cap was raised. A running core uses it next.')
    return 0
  }

  if (command === 'ai' && sub === 'spend' && rest.length <= 1) {
    console.log(formatSpend(await showSpend(config, rest[0])).join('\n'))
    return 0
  }

  if (command === 'ai' && sub === 'voice' && rest.length === 0) {
    console.log(formatVoice(await showVoice(config)).join('\n'))
    return 0
  }
  if (command === 'ai' && sub === 'voice' && rest[0] === 'set' && rest.length > 1) {
    const { after } = await setVoice(config, rest.slice(1))
    console.log(formatVoice({ ...(await showVoice(config)), settings: after }).join('\n'))
    return 0
  }

  if (command === 'assistant' && sub === 'marks' && rest[0] === 'done') {
    console.log(`Closed mark #${String(await closeMark(config, rest.slice(1)))}.`)
    return 0
  }

  if (command === 'assistant' && sub === 'marks') {
    const { marks, timeZone } = await listMarks(config, parseMarksArgs(rest))
    if (marks.length === 0) console.log('No marks.')
    else console.log(marks.map((m) => formatMark(m, timeZone).join('\n')).join('\n\n'))
    return 0
  }

  if (command === 'assistant' && sub === 'turns' && rest[0] === 'forget') {
    const n = await forgetTurns(config, parseForgetArgs(rest.slice(1)))
    console.log(`Forgot ${String(n)} ${n === 1 ? 'turn' : 'turns'}.`)
    return 0
  }

  if (command === 'assistant' && sub === 'turns') {
    const args = parseTurnsArgs(rest)
    const { turns, timeZone } = await listTurns(config, args)
    if (args.json) console.log(JSON.stringify(turns, null, 2))
    else if (turns.length === 0) console.log('No turns kept yet.')
    else console.log(turns.map((t) => formatTurn(t, timeZone).join('\n')).join('\n\n'))
    return 0
  }

  if (command === 'assistant' && sub === 'tools' && rest.length === 0) {
    console.log(formatToolLoad(everyPortalLoad(PLUGINS)).join('\n'))
    return 0
  }

  console.error(USAGE)
  return 2
}

/**
 * A secret line: typed at a prompt that shows nothing (Enter ends it, Ctrl+C cancels), or all of
 * stdin when it is a pipe. Never an argument, which other processes can read.
 */
async function readSecretLine(prompt: string): Promise<string> {
  const stdin = process.stdin
  if (!stdin.isTTY) return readStdin()
  process.stderr.write(prompt)
  stdin.setRawMode(true)
  stdin.setEncoding('utf8')
  stdin.resume()
  return new Promise((resolve, reject) => {
    let text = ''
    const done = (err?: Error) => {
      stdin.off('data', onData)
      stdin.setRawMode(false)
      stdin.pause()
      process.stderr.write('\n')
      if (err === undefined) resolve(text)
      else reject(err)
    }
    const onData = (chunk: string) => {
      for (const c of chunk) {
        if (c === '\r' || c === '\n') {
          done()
          return
        }
        if (c === '\u0003') {
          done(new CliError('Cancelled.'))
          return
        }
        if (c === '\u007f' || c === '\b') text = text.slice(0, -1)
        else text += c
      }
      return undefined
    }
    stdin.on('data', onData)
  })
}

/** One line: typed at a prompt on a terminal, or the first line of stdin when it is a pipe. */
async function readLine(prompt: string): Promise<string> {
  process.stderr.write(prompt)
  if (!process.stdin.isTTY) return (await readStdin()).split(/\r?\n/)[0] ?? ''
  const rl = createInterface({ input: process.stdin, terminal: false })
  try {
    for await (const line of rl) return line
    return ''
  } finally {
    rl.close()
  }
}

/** All of stdin: a pipe, or what is typed up to Ctrl+Z (Windows) or Ctrl+D. */
async function readStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}

run(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code
  },
  (err: unknown) => {
    const expected =
      err instanceof ConfigError || err instanceof CliError || err instanceof LegacyHomeError
    console.error(expected ? err.message : err)
    process.exitCode = 1
  },
)
