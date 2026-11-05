// What core does with a message or a button press from the allowed chat (ADR-0011, ADR-0014).
// - Plain text: a plugin command that claims the whole message answers it (no AI); anything else
//   goes to the assistant, as /ask does.
// - /reset, /rules, /start and /help are core's; then plugins' commands.
// - Buttons whose data starts with "wb:" are core's, and carry a command (a plugin's, too).
// - Buttons whose data starts with "wa:" are alerts' (ADR-0015), and go to the alert's plugin.
// - v0.1's buttons for a command a cut-over plugin answers ("ring:snap") run that command.
// Everything else belongs to v0.1 until a plugin's port claims it, and goes to the forwarder
// (M3.6). A tool's chat photo goes to the chat before the assistant's answer. Logs record the
// command's name, how it came and lengths, never the text.
import { ActionError } from '@widgetbutler/sdk'
import type { Assistant } from '../assistant/assistant.ts'
import type { PhotoSender } from '../assistant/chat-photo.ts'
import type { Logger } from '../log.ts'
import type { TelegramClient, TgMessage, TgUpdate } from './client.ts'
import type { PluginCommands } from './commands.ts'
import { ALERT_CALLBACK, CORE_CALLBACK, esc, md2html, sendReply, type Reply } from './format.ts'

export { CORE_CALLBACK }

/** Hands an update core doesn't own to v0.1, which answers it with its own messages. */
export interface Forwarder {
  forward(update: TgUpdate): Promise<void>
}

/** Where alerts' button presses go (alerts/service.ts). */
export interface AlertButtons {
  press(
    chat: number,
    message: TgMessage | undefined,
    data: string,
    signal: AbortSignal,
  ): Promise<void>
}

/** How a message reached its handler, for the log. */
type Via = 'text' | 'slash' | 'button' | 'claim'

interface LogName {
  command: string
  via: Via
}

/** How often "typing…" is repeated while the assistant works (Telegram shows it for 5 s). */
const TYPING_EVERY_MS = 4500

const WHERE = 'Edit them in the WidgetButler hub (open it from the tray, then Assistant).'

const HELP = `<b>WidgetButler</b>
Just type what you want; I'll work out which widget it's for. For example:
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
  /** v0.1's side; null until the hand-off exists or without a legacy root. */
  forwarder: Forwarder | null
  /** Extra help, such as v0.1's commands while they still live there. */
  moreHelp?: () => Reply
  /** Plugins' commands (ADR-0014); none when not given. */
  commands?: PluginCommands | null
  /** Alerts' buttons (ADR-0015); none when not given. */
  alerts?: AlertButtons | null
  /**
   * The command a v0.1 button ("ring:snap", "cmd:/meal") runs in core now that a plugin answers
   * it there, or null while it's still v0.1's (forward.ts, legacyButtonCommand).
   */
  legacyButton?: (data: string) => string | null
}

export class TelegramDispatch {
  readonly #client: TelegramClient
  readonly #assistant: Assistant
  readonly #log: Logger
  readonly #forwarder: Forwarder | null
  readonly #moreHelp: (() => Reply) | undefined
  readonly #commands: PluginCommands | null
  readonly #alerts: AlertButtons | null
  readonly #legacyButton: (data: string) => string | null

  constructor(deps: DispatchDeps) {
    this.#client = deps.client
    this.#assistant = deps.assistant
    this.#log = deps.log
    this.#forwarder = deps.forwarder
    this.#moreHelp = deps.moreHelp
    this.#commands = deps.commands ?? null
    this.#alerts = deps.alerts ?? null
    this.#legacyButton = deps.legacyButton ?? (() => null)
  }

  /** A text message from the allowed chat, or the command a button carries. */
  async message(
    chat: number,
    update: TgUpdate,
    text: string,
    signal: AbortSignal,
    from: 'text' | 'button' = 'text',
  ): Promise<void> {
    const t0 = performance.now()
    const name: LogName = {
      command: commandName(text),
      via: from === 'button' ? 'button' : text.trim().startsWith('/') ? 'slash' : 'text',
    }
    try {
      const reply = await this.#command(chat, update, text, signal, name)
      if (reply !== null) await sendReply(this.#client, chat, reply)
      this.#log.info(
        { ...name, ok: true, ms: Math.round(performance.now() - t0), inChars: text.length },
        'telegram message',
      )
    } catch (err) {
      await this.#failed(chat, name, err, t0)
    }
  }

  /** A button press in the allowed chat. Core answers the press, so the button stops spinning. */
  async callback(
    chat: number,
    update: TgUpdate,
    id: string,
    data: string,
    signal: AbortSignal,
  ): Promise<void> {
    await this.#client.answerCallbackQuery(id).catch((err: unknown) => {
      this.#log.warn({ err }, 'could not answer a Telegram button press')
    })
    if (data.startsWith(CORE_CALLBACK)) {
      // Core's own buttons, and plugins', carry a command: "wb:/rules".
      await this.message(chat, update, data.slice(CORE_CALLBACK.length), signal, 'button')
      return
    }
    if (data.startsWith(ALERT_CALLBACK) && this.#alerts !== null) {
      const t0 = performance.now()
      try {
        await this.#alerts.press(chat, update.callback_query?.message, data, signal)
      } catch (err) {
        await this.#failed(chat, { command: 'alert', via: 'button' }, err, t0)
      }
      return
    }
    // v0.1's button for a command a cut-over plugin answers in core runs that command here.
    const command = this.#legacyButton(data)
    if (command !== null) {
      await this.message(chat, update, command, signal, 'button')
      return
    }
    const t0 = performance.now()
    try {
      await this.#toLegacy(chat, update, 'That button')
      this.#log.info(
        { button: data.split(':')[0], ms: Math.round(performance.now() - t0) },
        'telegram button',
      )
    } catch (err) {
      await this.#failed(chat, { command: 'button', via: 'button' }, err, t0)
    }
  }

  async #command(
    chat: number,
    update: TgUpdate,
    text: string,
    signal: AbortSignal,
    name: LogName,
  ): Promise<Reply | null> {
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
      return await this.#ask(chat, trimmed, signal)
    }
    const [first = '', ...rest] = trimmed.split(/\s+/)
    const cmd = first.toLowerCase().replace(/@.*$/, '')
    const arg = rest.join(' ')
    switch (cmd) {
      case '/start':
      case '/help': {
        const parts = [HELP]
        const mine = commands?.help() ?? null
        if (mine !== null) parts.push(mine)
        const more = this.#moreHelp?.()
        if (more !== undefined) parts.push(more.text)
        return { text: parts.join('\n\n'), ...(more?.buttons ? { buttons: more.buttons } : {}) }
      }
      case '/ask':
        return arg === ''
          ? { text: 'Usage: /ask &lt;question&gt; — or just type a question.' }
          : await this.#ask(chat, arg, signal)
      case '/reset':
        await this.#assistant.reset('telegram', String(chat))
        return { text: '🧹 Conversation memory cleared.' }
      case '/rules':
        return this.#rules()
      default: {
        const plugin = commands?.find(cmd.slice(1))
        if (commands !== null && plugin !== undefined)
          return await commands.run(plugin, arg, signal)
        await this.#toLegacy(chat, update, 'That command')
        return null
      }
    }
  }

  async #ask(chat: number, question: string, signal: AbortSignal): Promise<Reply> {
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

  /** Hands an update to v0.1, or says it can't. */
  async #toLegacy(chat: number, update: TgUpdate, what: string): Promise<void> {
    if (this.#forwarder === null) {
      await sendReply(this.#client, chat, {
        text: `${what} isn't in the new WidgetButler yet, and v0.1 isn't connected to it.`,
      })
      return
    }
    await this.#forwarder.forward(update)
  }

  async #failed(chat: number, name: LogName, err: unknown, t0: number): Promise<void> {
    const ms = Math.round(performance.now() - t0)
    let text: string
    if (err instanceof ActionError) {
      this.#log.info({ ...name, ok: false, code: err.code, ms }, 'telegram message')
      text = `⚠️ ${esc(err.message)}`
    } else {
      this.#log.error({ err, ...name, ms }, 'telegram message failed')
      text = "⚠️ Something went wrong. The details are in core's log."
    }
    await sendReply(this.#client, chat, { text }).catch((e: unknown) => {
      this.#log.warn({ err: e }, 'could not send a Telegram error reply')
    })
  }
}
