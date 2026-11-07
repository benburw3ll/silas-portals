// `pnpm dev:bot` (or `node scripts/dev-bot.ts`): a dev core on the dev bot, beside the installed app (#199). It polls the dev bot
// (telegram.dev-bot-token, never the real bot's) from one dev home that every worktree shares, so
// the token and the /start pairing are set up once, and that home's lock lets only one dev core
// poll the dev bot at a time. See docs/testing/telegram-door.md.
//   pnpm dev:bot setup        once: store the dev bot's token (pasted on stdin), switch it on
//   pnpm dev:bot              run a dev core on the dev bot until Ctrl+C
//   pnpm dev:bot <command>    any `cli` command on the dev bot's home, such as doctor or
//                             telegram profile
//   SILAS_HOME   the dev bot's home (default .dev-bot-home in the main checkout); never the real one
//   --real-ai    AI through the dev key (anthropic.dev-api-key), under the home's caps; the
//                default is the fake AI client, which spends nothing
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ConfigError } from '../apps/core/src/config.ts'
import { HOME_IN_USE_EXIT_CODE, HomeInUseError } from '../apps/core/src/home-lock.ts'
import { readCoreFile } from '../apps/core/src/core-file.ts'
import { CliError } from '../apps/core/src/ops/database.ts'
import { resolvePaths } from '../apps/core/src/paths.ts'
import {
  devBotEnv,
  devBotName,
  devBotPreflight,
  setupDevBot,
} from '../apps/core/src/ops/dev-door.ts'

const repo = fileURLToPath(new URL('..', import.meta.url))
const args = process.argv.slice(2).filter((a) => a !== '--')
const realAi = args.includes('--real-ai')
const command = args.filter((a) => a !== '--real-ai')

/** .dev-bot-home in the main checkout, which every worktree of it shares. */
function sharedHome(): string {
  const git = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
    cwd: repo,
    encoding: 'utf8',
  })
  const common = git.status === 0 ? git.stdout.trim() : ''
  return join(common === '' ? repo : dirname(common), '.dev-bot-home')
}

/** All of stdin: a pipe, or what is pasted up to Ctrl+Z then Enter (Windows) or Ctrl+D. */
async function readStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}

/** Says which bot the token is for, so a real bot's token pasted by mistake shows at once. */
async function sayBot(config: Parameters<typeof devBotName>[0]): Promise<void> {
  const name = await devBotName(config)
  console.log(
    name === null
      ? "Telegram didn't answer, so the bot's name isn't known yet."
      : `The token is ${name}'s: check that this is the dev bot, not the real one.`,
  )
}

function run(entry: string, entryArgs: string[], env: Record<string, string>, lifeline: boolean) {
  const child = spawn(process.execPath, [join(repo, 'apps', 'core', 'src', entry), ...entryArgs], {
    env: lifeline ? { ...env, SILAS_LIFELINE: 'stdin' } : env,
    stdio: [lifeline ? 'pipe' : 'inherit', 'inherit', 'inherit'],
  })
  if (lifeline) {
    process.once('SIGINT', () => child.stdin?.end())
    process.once('SIGTERM', () => child.stdin?.end())
  }
  child.once('exit', (code) => {
    if (lifeline && code === HOME_IN_USE_EXIT_CODE) {
      console.error('A dev core already runs on the dev bot. Stop it first: one poller per bot.')
    }
    process.exit(code ?? 1)
  })
  return child
}

/**
 * Asks the dev core this script started for a pairing code (#297), with the admin token only that
 * core holds (in memory, as the shell's). Null when it doesn't answer within a minute.
 */
async function pairCode(home: string, pid: number, admin: string): Promise<string | null> {
  const file = resolvePaths(home).coreFile
  for (let i = 0; i < 60; i++) {
    const info = await readCoreFile(file)
    if (info?.pid === pid) {
      try {
        const res = await fetch(`http://127.0.0.1:${String(info.port)}/v1/telegram/pair`, {
          method: 'POST',
          headers: { authorization: `Bearer ${admin}` },
          signal: AbortSignal.timeout(5_000),
        })
        return res.ok ? ((await res.json()) as { code: string }).code : null
      } catch {
        // Not listening yet: try again.
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000))
  }
  return null
}

try {
  const { env, config } = devBotEnv(process.env, sharedHome(), { realAi })
  if (command[0] === 'setup' && command.length === 1) {
    console.log(`Paste the dev bot's token, then press Enter, Ctrl+Z and Enter (Ctrl+D elsewhere).`)
    await setupDevBot(config, await readStdin())
    console.log(`The dev bot is set up in ${config.home}.`)
    await sayBot(config)
    console.log(
      'Next: node scripts/dev-bot.ts, then send /start and the code it prints to the dev bot from your phone.',
    )
  } else if (command[0] === 'install') {
    throw new CliError('install is the owner’s command for the real app, not one for the dev bot.')
  } else if (command.length > 0) {
    run('cli.ts', command, env, false)
  } else {
    const { chatSet } = await devBotPreflight(config)
    await sayBot(config)
    console.log(
      `Dev core on the dev bot, home ${config.home}, ${realAi ? 'real AI (dev key)' : 'fake AI'}.`,
    )
    if (chatSet) run('main.ts', [], env, true)
    else {
      // A /start needs a code from the running core (#297): this run's core gets a token for it.
      const admin = randomBytes(32).toString('base64url')
      const child = run('main.ts', [], { ...env, SILAS_BOOTSTRAP_TOKEN: admin }, true)
      const code = child.pid === undefined ? null : await pairCode(config.home, child.pid, admin)
      console.log(
        code === null
          ? 'No pairing code: the dev core did not answer. Stop it and run this again.'
          : `Send /start ${code} to the dev bot from your phone within 5 minutes: that chat becomes its only one.`,
      )
    }
  }
} catch (err) {
  const known =
    err instanceof CliError || err instanceof ConfigError || err instanceof HomeInUseError
  console.error(known ? err.message : err)
  process.exit(1)
}
