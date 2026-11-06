// `pnpm dev:chat`: the whole Telegram door in a terminal (#199). A dev core on the worktree's dev
// home (the one `pnpm dev` uses, so stop that first), answering through core's real Telegram
// dispatcher and the fake client: nothing reaches Telegram. See docs/testing/telegram-door.md.
//   SILAS_HOME   data home (default <repo>/.dev-home); never the real one
//   --real-ai    AI through the dev key (anthropic.dev-api-key), under the home's caps; the
//                default is the fake AI client, which spends nothing
// Lines piped in (not a terminal) run one after another, each once core has answered the last.
import { join } from 'node:path'
import { clearLine, createInterface, cursorTo, type Interface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { ConfigError } from '../apps/core/src/config.ts'
import { HomeInUseError } from '../apps/core/src/home-lock.ts'
import { CliError } from '../apps/core/src/ops/database.ts'
import { devChatConfig } from '../apps/core/src/ops/dev-door.ts'
import { TERMINAL_HELP, TerminalChat } from '../apps/core/src/telegram/terminal.ts'

const repo = fileURLToPath(new URL('..', import.meta.url))
const args = process.argv.slice(2)
const realAi = args.includes('--real-ai')
const tty = process.stdin.isTTY

// The prompt, made once core is up, so no piped line is read before the chat can take it.
const shown: { rl?: Interface } = {}
const print = (line: string) => {
  if (tty) {
    clearLine(process.stdout, 0)
    cursorTo(process.stdout, 0)
  }
  console.log(line)
  if (tty) shown.rl?.prompt(true)
}

let chat: TerminalChat
try {
  const config = devChatConfig(process.env, join(repo, '.dev-home'), { realAi })
  console.log(`Terminal chat on ${config.home}: ${realAi ? 'real AI (dev key)' : 'fake AI'}`)
  console.log(`${TERMINAL_HELP}\n`)
  chat = await TerminalChat.start(config, { print })
} catch (err) {
  const known = err instanceof CliError || err instanceof ConfigError
  const inUse = err instanceof HomeInUseError
  console.error(
    inUse
      ? `${err.message}\nStop the core on that home (pnpm dev, say), or set SILAS_HOME to another dev home.`
      : known
        ? err.message
        : err,
  )
  process.exit(1)
}

const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: 'you › ' })
shown.rl = rl

let stopping: Promise<void> | undefined
const stop = () => {
  stopping ??= chat.stop().then(() => process.exit(0))
  return stopping
}
process.once('SIGINT', () => void stop())
rl.on('SIGINT', () => void stop())

// In a terminal each line goes at once, so a press can overtake a slow turn as on the phone;
// piped lines wait their turn, so a script reads back in order.
let queue = Promise.resolve(true)
rl.on('line', (line) => {
  const run = async (go: boolean) => {
    if (!go) return false
    const keep = await chat.input(line).catch((err: unknown) => {
      print(`✗ ${String(err)}`)
      return true
    })
    if (!keep) await stop()
    return keep
  }
  if (tty) void run(true)
  else queue = queue.then(run)
})
rl.on('close', () => void queue.then(stop))
if (tty) rl.prompt()
