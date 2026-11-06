// What core does with a message or a button press from the allowed chat (ADR-0011, ADR-0014).
// - Plain text: a plugin command that claims the whole message answers it (no AI); anything else
//   goes to the assistant, as /ask does.
// - /reset, /rules, /start and /help are core's; then plugins' commands.
// - Buttons whose data starts with "wb:" are core's, and carry a command (a plugin's, too).
// - Buttons whose data starts with "wa:" are alerts' (ADR-0015), and go to the alert's plugin.
// Any other command or button (such as one under an old v0.1 message) gets a short "unknown"
// reply. A tool's chat photo goes to the chat before the assistant's answer. Logs record the
// command's name, how it came and lengths, never the text.
import { ActionError } from '@silas/sdk'
import { timedOut } from '../abort.ts'
import type { Assistant } from '../assistant/assistant.ts'
import type { PhotoSender } from '../assistant/chat-photo.ts'
import { cancelText } from '../assistant/loop.ts'
import type { Logger } from '../log.ts'
import type { TelegramClient, TgMessage, TgUpdate } from './client.ts'
import type { PluginCommands } from './commands.ts'
import {
  ALERT_CALLBACK,
  CORE_CALLBACK,
  deliver,
  esc,
  md2html,
  sendReply,
  type Reply,
} from './format.ts'

export { CORE_CALLBACK }

/** Core's commands that run a turn or change its chat memory, so they wait their turn (#194). */
const TURN_COMMANDS: ReadonlySet<string> = new Set(['/ask', '/think', '/reset'])

/** Where alerts' button presses go (alerts/service.ts). */
export interface AlertButtons {
  press(
    chat: number,
    message: TgMessage | undefined,
    data: string,
    signal: AbortSignal,
  ): Promise<void>
  /** The longest a press may take by the alerts' own limits. */
  limitMs?(): number
}

/** How a message reached its handler, for the log. */
type Via = 'text' | 'slash' | 'button' | 'claim'

interface LogName {
  command: string
  via: Via
}

/** How often "typing…" is repeated while the assistant works (Telegram shows it for 5 s). */
const TYPING_EVERY_MS = 4500

const WHERE = 'You can also edit them in the hub: open it from the tray, then Assistant.'

const UNKNOWN_COMMAND = 'Unknown command. /help lists what I can do.'
const UNKNOWN_BUTTON = 'That button no longer works. /help lists what I can do.'

/** /help and /start, headed with the assistant's name from its settings. */
const help = (name: string) => `<b>${esc(name)}</b>, your assistant in Silas Portals
Just type what you want; I'll work out which area it's for. For example:
• turn off the lights · make the living room cozy
• how much has my weight changed this month
• what's left to eat today · did anyone come to the door
Commands:
/ask &lt;question&gt; — same as just typing
/rules — the rules I follow. Say "from now on …" to teach me a new one
/reset — clear our conversation memory
/help — this list`

/** The command's name for the log, never its text: "/plan <change>" is "/plan", text is "ask". */
export const commandName = (text: string): string =>
  !text.startsWith('/')
    ? 'ask'
    : '/' + (/^\/([a-z_]{1,32})(?:@\S*)?(?:\s|$)/i.exec(text)?.[1]?.toLowerCase() ?? '?')

export interface DispatchDeps {
  client: TelegramClient
  assistant: Assistant
  log: Logger
  /** Plugins' commands (ADR-0014); none when not given. */
  commands?: PluginCommands | null
  /** Alerts' buttons (ADR-0015); none when not given. */
  alerts?: AlertButtons | null
}

export class TelegramDispatch {
  readonly #client: TelegramClient
  readonly #assistant: Assistant
  readonly #log: Logger
  readonly #commands: PluginCommands | null
  readonly #alerts: AlertButtons | null

  constructor(deps: DispatchDeps) {
    this.#client = deps.client
    this.#assistant = deps.assistant
    this.#log = deps.log
    this.#commands = deps.commands ?? null
    this.#alerts = deps.alerts ?? null
  }

  /** What the assistant is called now (its settings), for the replies core writes itself. */
  assistantName(): string {
    return this.#assistant.store.get().name
  }

  /** How long one turn may run (the assistant's `turnSeconds`), read afresh for each turn. */
  turnMs(): number {
    return this.#assistant.store.get().limits.turnSeconds * 1000
  }

  /**
   * Whether a message may run an assistant turn or touch its chat memory. Those wait their turn,
   * one at a time, under the turn's deadline. Everything else is answered at once (#194): core's
   * own commands, and plugins' commands under their own time limits. A plugin command may still
   * call AI (ctx.ai, reserved against the caps up front), but it is no assistant turn and keeps
   * no chat memory. A plain message may be a plugin's claim, but only the plugins can say, so it
   * waits its turn too.
   */
  needsTurn(text: string): boolean {
    const t = text.trim()
    return !t.startsWith('/') || TURN_COMMANDS.has(commandName(t))
  }

  /** The same for a button: one of core's that carries such a command. Alerts' buttons don't. */
  buttonNeedsTurn(data: string): boolean {
    return data.startsWith(CORE_CALLBACK) && this.needsTurn(data.slice(CORE_CALLBACK.length))
  }

  /** The longest a command that doesn't wait its turn may take: a plugin's own limit, else 0. */
  limitMs(text: string): number {
    const name = commandName(text.trim()).slice(1)
    return this.#commands?.find(name)?.def.timeoutMs ?? 0
  }

  /** The same for a button: its command's limit, or the alerts' for one of theirs. */
  buttonLimitMs(data: string): number {
    if (data.startsWith(CORE_CALLBACK)) return this.limitMs(data.slice(CORE_CALLBACK.length))
    return data.startsWith(ALERT_CALLBACK) ? (this.#alerts?.limitMs?.() ?? 0) : 0
  }

  /** A text message from the allowed chat, or the command a button carries. */
  async message(
    chat: number,
    text: string,
    signal: AbortSignal,
    from: 'text' | 'button' = 'text',
    /** The words of the message this one replies to, as context for Silas (#196). */
    quoted?: string,
  ): Promise<void> {
    const t0 = performance.now()
    const name: LogName = {
      command: commandName(text),
      via: from === 'button' ? 'button' : text.trim().startsWith('/') ? 'slash' : 'text',
    }
    let reply: Reply
    try {
      reply = await this.#command(chat, text, signal, name, quoted)
    } catch (err) {
      await this.#failed(chat, name, err, t0, signal)
      return
    }
    // Whatever the send comes to, the command ran: a reply that can't go out is never a reason to
    // run it again, and deliver logs it.
    const sent = await deliver(this.#client, chat, reply, this.#log)
    this.#log.info(
      { ...name, ok: true, sent, ms: Math.round(performance.now() - t0), inChars: text.length },
      'telegram message',
    )
  }

  /**
   * A button press in the allowed chat. The service answered the press when it arrived, so the
   * button stopped spinning; this runs what it asks for.
   */
  async callback(chat: number, update: TgUpdate, data: string, signal: AbortSignal): Promise<void> {
    if (data.startsWith(CORE_CALLBACK)) {
      // Core's own buttons, and plugins', carry a command: "wb:/rules".
      await this.message(chat, data.slice(CORE_CALLBACK.length), signal, 'button')
      return
    }
    if (data.startsWith(ALERT_CALLBACK) && this.#alerts !== null) {
      const t0 = performance.now()
      try {
        await this.#alerts.press(chat, update.callback_query?.message, data, signal)
      } catch (err) {
        await this.#failed(chat, { command: 'alert', via: 'button' }, err, t0, signal)
      }
      return
    }
    // No one's button now, such as one under an old v0.1 message.
    this.#log.info({ button: data.split(':')[0] }, 'unknown telegram button')
    await deliver(this.#client, chat, { text: UNKNOWN_BUTTON }, this.#log)
  }

  async #command(
    chat: number,
    text: string,
    signal: AbortSignal,
    name: LogName,
    quoted: string | undefined,
  ): Promise<Reply> {
    const trimmed = text.trim()
    const commands = this.#commands
    if (!trimmed.startsWith('/')) {
      // A plugin may take the whole message (a keyword of its own), so it never costs AI.
      const claimed = commands === null ? null : await commands.claim(trimmed, signal)
      if (commands !== null && claimed !== null) {
        name.command = `/${claimed.command.def.command}`
        name.via = 'claim'
        return await commands.run(claimed.command, claimed.arg, signal)
      }
      return await this.#ask(chat, trimmed, signal, quoted)
    }
    const [first = '', ...rest] = trimmed.split(/\s+/)
    const cmd = first.toLowerCase().replace(/@.*$/, '')
    const arg = rest.join(' ')
    switch (cmd) {
      case '/start':
      case '/help': {
        const plugins = commands?.help() ?? null
        const text = help(this.assistantName())
        return { text: plugins === null ? text : `${text}\n\n${plugins}` }
      }
      case '/ask':
        return arg === ''
          ? { text: 'Usage: /ask &lt;question&gt; — or just type a question.' }
          : await this.#ask(chat, arg, signal, quoted)
      case '/think':
        return arg === ''
          ? { text: 'Usage: /think &lt;question&gt; — asks with the larger model.' }
          : await this.#ask(chat, arg, signal, quoted, true)
      case '/reset':
        await this.#assistant.reset('telegram', String(chat))
        return { text: '🧹 Conversation memory cleared.' }
      case '/rules':
        return this.#rules()
      default: {
        const plugin = commands?.find(cmd.slice(1))
        if (commands !== null && plugin !== undefined)
          return await commands.run(plugin, arg, signal)
        return { text: esc(commands?.off(cmd.slice(1)) ?? UNKNOWN_COMMAND) }
      }
    }
  }

  async #ask(
    chat: number,
    question: string,
    signal: AbortSignal,
    quoted: string | undefined,
    think = false,
  ): Promise<Reply> {
    const typing = () => {
      this.#client.sendChatAction(chat, 'typing').catch(() => undefined)
    }
    typing()
    const timer = setInterval(typing, TYPING_EVERY_MS)
    // A tool's chat photo (a doorbell snapshot) comes here before the answer; its caption is
    // plain text.
    const sendPhoto: PhotoSender = (photo, caption) =>
      sendReply(this.#client, chat, { text: caption === undefined ? '' : esc(caption), photo })
    try {
      const result = await this.#assistant.ask('telegram', String(chat), question, signal, {
        sendPhoto,
        ...(quoted === undefined ? {} : { quoted }),
        think,
      })
      return { text: md2html(result.text) }
    } finally {
      clearInterval(timer)
    }
  }

  #rules(): Reply {
    const rules = this.#assistant.store.get().rules
    if (rules.length === 0) {
      return { text: `No rules yet. Say "from now on …" to teach me one. ${WHERE}` }
    }
    const list = rules.map((r, i) => `${r.on ? '✅' : '⏸'} ${String(i + 1)}. ${esc(r.text)}`)
    return {
      text: `<b>Your rules</b>\n${list.join('\n')}\nSay "from now on …" to teach me a new one. ${WHERE}`,
    }
  }

  async #failed(
    chat: number,
    name: LogName,
    err: unknown,
    t0: number,
    signal: AbortSignal,
  ): Promise<void> {
    const ms = Math.round(performance.now() - t0)
    let text: string
    if (err instanceof ActionError) {
      this.#log.info({ ...name, ok: false, code: err.code, ms }, 'telegram message')
      text = `⚠️ ${esc(err.message)}`
    } else if (signal.aborted) {
      // The turn's deadline, or core stopping, ended it outside the assistant's own loop (which
      // answers for itself), such as while a plugin looked at the message.
      const stop = timedOut(signal) ? 'deadline' : 'cancelled'
      this.#log.info({ ...name, ok: false, stop, ms }, 'telegram message')
      text = esc(cancelText(signal))
    } else {
      this.#log.error({ err, ...name, ms }, 'telegram message failed')
      text = "⚠️ Something went wrong. The details are in core's log."
    }
    await deliver(this.#client, chat, { text }, this.#log)
  }
}
