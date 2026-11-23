// The terminal chat (#199, `pnpm dev:chat`): core's real Telegram service and dispatcher (lanes,
// deadlines, kinds, commands, alerts), driven from a terminal through the fake client, so what
// works here works on the phone, with no network. What core sends is shown as text: a photo as
// one line with its kind, size and caption (an album as a line per photo), and every button numbered, so it is pressed by its
// number or its data. A portal's action or job can be run too, to raise its alerts.
import { readFile } from 'node:fs/promises'
import type { Config } from '../config.ts'
import { startCore, type RunningCore, type StartOptions } from '../core.ts'
import type {
  Button,
  EditMessage,
  SendMediaGroup,
  SendMessage,
  SendPhoto,
  TgMessage,
  TgUpdate,
} from './client.ts'
import { FakeTelegramClient } from './fake-client.ts'
import { plain } from './format.ts'
import { TelegramStore, type TelegramState } from './store.ts'

/** The chat the terminal speaks from when the home has none yet: a made-up id. */
export const TERMINAL_CHAT_ID = 1001

/** How much of an action's output is shown. */
const OUTPUT_CHARS = 600

export const TERMINAL_HELP = `Type as you would in Telegram: words, or a command such as /help.
  :p <n>                  press button [n]; or :p <data>, such as :p wb:/help
  :action <name> [json]   call a portal's action as a widget does (it may raise an alert)
  :job <name>             run a portal's job now
  :voice <seconds> <text> send a voice note that says <text> (once voice notes are on)
  :photo <file> [caption] send a JPEG or PNG file as a photo (a path with no spaces)
  :help                   this list
  :q                      quit (or Ctrl+C)
Start a message with :: to send one that begins with a colon.`

interface ShownButton {
  data: string
  messageId: number
  photo: boolean
}

/** The fake client, showing what core sends as text as it goes through. */
export class TerminalTelegramClient extends FakeTelegramClient {
  readonly #print: (line: string) => void
  /** Buttons on screen by number; an edit replaces a message's with its own, as Telegram does. */
  readonly #buttons = new Map<number, ShownButton>()
  #nextButton = 1
  #last: { id: number; photo: boolean } | null = null
  #polled = 0
  #waiters: { offset: number; resolve: () => void }[] = []

  constructor(print: (line: string) => void) {
    super()
    this.#print = print
  }

  override getUpdates(offset: number, timeoutSec: number, signal: AbortSignal) {
    this.#polled = Math.max(this.#polled, offset)
    this.#waiters = this.#waiters.filter((w) => {
      if (w.offset > offset) return true
      w.resolve()
      return false
    })
    return super.getUpdates(offset, timeoutSec, signal)
  }

  /** Resolves once the poller has taken every update before `offset` in. */
  taken(offset: number): Promise<void> {
    if (this.#polled >= offset) return Promise.resolve()
    return new Promise((resolve) => this.#waiters.push({ offset, resolve }))
  }

  override async sendMessage(body: SendMessage): Promise<{ message_id: number }> {
    const sent = await super.sendMessage(body)
    const text = body.parse_mode === 'HTML' ? plain(body.text) : body.text
    this.#show(sent.message_id, false, `${silent(body)}${text}`, body.reply_markup)
    return sent
  }

  override async sendPhoto(body: SendPhoto): Promise<{ message_id: number }> {
    const sent = await super.sendPhoto(body)
    const caption = body.parse_mode === 'HTML' ? plain(body.caption) : body.caption
    const line = `${silent(body)}${photoLine(body.photo, caption)}`
    this.#show(sent.message_id, true, line, body.reply_markup)
    return sent
  }

  /** An album (#1035): one line per photo, in order, each with its caption. */
  override async sendMediaGroup(body: SendMediaGroup): Promise<{ message_id: number }[]> {
    const sent = await super.sendMediaGroup(body)
    const of = String(body.photos.length)
    for (const [i, p] of body.photos.entries()) {
      const id = sent[i]?.message_id ?? 0
      this.#show(
        id,
        true,
        `${silent(body)}${photoLine(p.photo, p.caption, `${String(i + 1)}/${of}`)}`,
      )
    }
    return sent
  }

  override async editMessage(body: EditMessage, caption: boolean): Promise<void> {
    await super.editMessage(body, caption)
    for (const [n, b] of this.#buttons) if (b.messageId === body.message_id) this.#buttons.delete(n)
    const text = body.parse_mode === 'HTML' ? plain(body.text) : body.text
    // An edit that brings buttons (/rules' list after a switch, #290) shows them, numbered anew.
    const rows = this.#rows(body.message_id, caption, body.reply_markup)
    this.#print(indent([`✎ (edited) ${text}`, ...rows].join('\n')))
  }

  /** A button on screen by its number. */
  button(n: number): ShownButton | undefined {
    return this.#buttons.get(n)
  }

  /** The newest button on screen with this data. */
  buttonWith(data: string): ShownButton | undefined {
    return [...this.#buttons.values()].findLast((b) => b.data === data)
  }

  /** The last message core sent, for a button pressed by data with none on screen. */
  get last(): { id: number; photo: boolean } | null {
    return this.#last
  }

  #show(id: number, photo: boolean, text: string, markup?: { inline_keyboard: Button[][] }) {
    this.#last = { id, photo }
    this.#print(indent([text, ...this.#rows(id, photo, markup)].join('\n')))
  }

  /** A message's buttons, numbered and put on screen: one line per row. */
  #rows(id: number, photo: boolean, markup?: { inline_keyboard: Button[][] }): string[] {
    return (markup?.inline_keyboard ?? []).map((row) =>
      row
        .map((b) => {
          const n = this.#nextButton++
          this.#buttons.set(n, { data: b.callback_data, messageId: id, photo })
          return `[${String(n)}] ${b.text} (${b.callback_data})`
        })
        .join('   '),
    )
  }
}

const silent = (body: { disable_notification?: boolean }) =>
  body.disable_notification === true ? '(silent) ' : ''

/** A photo as one line: its kind and size (and its place in an album), then its caption. */
const photoLine = (photo: SendPhoto['photo'], caption: string, place?: string) => {
  const kind = photo.mediaType === 'image/png' ? 'PNG' : 'JPEG'
  const size = `${(photo.data.byteLength / 1024).toFixed(1)} KB`
  const at = place === undefined ? '' : ` ${place}`
  return `[photo${at}: ${kind}, ${size}]${caption === '' ? '' : ` ${caption}`}`
}

/** Core's side of the chat: marked, with every line after the first indented under it. */
const indent = (text: string) => `◂ ${text.replaceAll('\n', '\n  ')}`

/** A dev core and the chat it answers in the terminal. */
export class TerminalChat {
  readonly core: RunningCore
  readonly client: TerminalTelegramClient
  readonly #print: (line: string) => void
  readonly #store: TelegramStore
  readonly #before: TelegramState
  readonly #chat: number
  #nextUpdate: number
  #nextMessage = 1

  private constructor(
    core: RunningCore,
    client: TerminalTelegramClient,
    print: (line: string) => void,
    store: TelegramStore,
    before: TelegramState,
  ) {
    this.core = core
    this.client = client
    this.#print = print
    this.#store = store
    this.#before = before
    this.#chat = before.chatId ?? TERMINAL_CHAT_ID
    // From the stored offset: the poller skips any update before it.
    this.#nextUpdate = Math.max(before.offset, 1)
  }

  /**
   * Starts a core on `config`'s home with the terminal's fake client, whatever the config says,
   * switches its bot on for this run, and pairs the chat with /start and a fresh pairing code
   * when the home has none.
   */
  static async start(
    config: Config,
    opts: { print: (line: string) => void; core?: Pick<StartOptions, 'plugins' | 'widgets'> },
  ): Promise<TerminalChat> {
    const client = new TerminalTelegramClient(opts.print)
    const core = await startCore(
      { ...config, telegramClient: 'fake' },
      { ...opts.core, stdout: false, telegramClient: client },
    )
    try {
      const store = new TelegramStore(core.db)
      const before = await store.get()
      if (before.mode !== 'on') {
        await store.update({ mode: 'on' })
        await core.telegram.start()
      }
      const chat = new TerminalChat(core, client, opts.print, store, before)
      // A /start needs the live pairing code (#297), made here as the hub's button would.
      if (before.chatId === null) await chat.say(`/start ${(await core.telegram.pair()).code}`)
      return chat
    } catch (err) {
      await core.stop('terminal chat failed to start')
      throw err
    }
  }

  /** Handles one line typed; false once the person asks to quit. */
  async input(line: string): Promise<boolean> {
    const text = line.trim()
    if (text === '') return true
    if (text.startsWith('::')) {
      await this.say(text.slice(1))
      return true
    }
    if (!text.startsWith(':')) {
      await this.say(text)
      return true
    }
    const [command = '', ...rest] = text.slice(1).split(/\s+/)
    const arg = text.slice(1 + command.length).trim()
    switch (command) {
      case 'q':
      case 'quit':
        return false
      case 'p':
      case 'press':
        await this.press(arg)
        break
      case 'action':
        await this.action(rest[0] ?? '', arg.slice((rest[0] ?? '').length).trim())
        break
      case 'job':
        await this.job(arg)
        break
      case 'voice':
        await this.voice(arg)
        break
      case 'photo':
        await this.photo(arg)
        break
      default:
        this.#print(TERMINAL_HELP)
    }
    return true
  }

  /** Sends words or a command, as the phone would, and waits until core has answered. */
  async say(text: string): Promise<void> {
    const update_id = this.#nextUpdate++
    this.client.push({ update_id, message: { ...this.#message(this.#nextMessage++), text } })
    await this.#answered(update_id)
  }

  /**
   * Sends a voice note `seconds` long that "says" `text` (#212): the fake transcriber reads its
   * bytes back as the text. Voice notes must be on: `pnpm dev:chat ai voice set transcriber=groq`.
   */
  async voice(arg: string): Promise<void> {
    const [secs = '', ...words] = arg.split(/\s+/)
    const seconds = Number(secs)
    if (!Number.isFinite(seconds) || seconds <= 0 || words.length === 0) {
      this.#print('Usage: :voice <seconds> <text>, such as :voice 4 turn off the lights')
      return
    }
    const update_id = this.#nextUpdate++
    const fileId = `terminal-voice-${String(update_id)}`
    this.client.files.set(fileId, { data: new TextEncoder().encode(words.join(' ')) })
    const voice = { file_id: fileId, duration: seconds, mime_type: 'audio/ogg' }
    this.client.push({ update_id, message: { ...this.#message(this.#nextMessage++), voice } })
    await this.#answered(update_id)
  }

  /**
   * Sends an image file as a photo with its caption, as the phone would (#1099): a portal's photo
   * claim, Photos' keep and Silas all get it the way a real one arrives. Use a made-up picture.
   */
  async photo(arg: string): Promise<void> {
    const [file = '', ...words] = arg.split(/\s+/)
    let data: Uint8Array
    try {
      data = await readFile(file)
    } catch {
      this.#print('Usage: :photo <file> [caption], such as :photo C:/tmp/room.jpg todo the study')
      return
    }
    const update_id = this.#nextUpdate++
    const fileId = `terminal-photo-${String(update_id)}`
    this.client.files.set(fileId, { data })
    // Core tells the type and the size from the bytes; Telegram's own numbers are not trusted.
    const photo = [{ file_id: fileId, width: 1, height: 1, file_size: data.length }]
    const caption = words.join(' ')
    this.client.push({
      update_id,
      message: {
        ...this.#message(this.#nextMessage++),
        photo,
        ...(caption === '' ? {} : { caption }),
      },
    })
    await this.#answered(update_id)
  }

  /** Presses a button by its number on screen, or by its data. */
  async press(target: string): Promise<void> {
    if (target === '') {
      this.#print('Which button? :p <n> or :p <data>')
      return
    }
    const byNumber = /^\d+$/.test(target)
    const shown = byNumber ? this.client.button(Number(target)) : this.client.buttonWith(target)
    if (shown === undefined && byNumber) {
      this.#print(`No button [${target}] on screen.`)
      return
    }
    // Data with no such button on screen goes as it is, like a button under an old message.
    const on = shown ?? {
      messageId: this.client.last?.id ?? 0,
      photo: this.client.last?.photo ?? false,
    }
    const update_id = this.#nextUpdate++
    const update: TgUpdate = {
      update_id,
      callback_query: {
        id: `terminal-${String(update_id)}`,
        data: shown?.data ?? target,
        message: { ...this.#message(on.messageId), ...(on.photo ? { photo: [] } : {}) },
      },
    }
    this.client.push(update)
    await this.#answered(update_id)
  }

  /** Calls a portal's action as a widget does; any alert it raises shows in the chat. */
  async action(name: string, json: string): Promise<void> {
    if (name === '') {
      this.#print('Which action? :action <name> [json], such as :action example.nudge {"key":"a"}')
      return
    }
    let input: unknown = {}
    if (json !== '') {
      try {
        input = JSON.parse(json)
      } catch {
        this.#print(`Not JSON: ${json}`)
        return
      }
    }
    const out = await this.core.plugins.call(name, input, {
      caller: { kind: 'telegram', id: 'terminal' },
    })
    if (out.ok) {
      const shown = out.output === undefined ? 'nothing' : JSON.stringify(out.output)
      this.#print(`→ ${shown.length > OUTPUT_CHARS ? `${shown.slice(0, OUTPUT_CHARS)}…` : shown}`)
    } else {
      this.#print(`✗ ${out.error}${out.message === undefined ? '' : `: ${out.message}`}`)
    }
    await this.core.telegram.idle()
  }

  /** Runs a portal's job now and says how it ended; any alert it raises shows in the chat. */
  async job(name: string): Promise<void> {
    const started = this.core.scheduler.runNow(name)
    if (started === 'unknown') {
      const jobs = (await this.core.scheduler.list()).map((j) => j.name)
      this.#print(`No job "${name}". Jobs: ${jobs.join(', ')}`)
      return
    }
    await this.core.scheduler.idle()
    const job = (await this.core.scheduler.list()).find((j) => j.name === name)
    const error = job?.lastError == null ? '' : `: ${job.lastError}`
    this.#print(`→ ${name}: ${job?.lastStatus ?? 'ran'}${error}`)
    await this.core.telegram.idle()
  }

  /** Stops core, switching the bot back off when this run switched it on. */
  async stop(): Promise<void> {
    if (this.#before.mode !== 'on') await this.#store.update({ mode: this.#before.mode })
    await this.core.stop('terminal chat ended')
  }

  #message(id: number): TgMessage {
    return {
      message_id: id,
      chat: { id: this.#chat, type: 'private' },
      date: Math.floor(Date.now() / 1000),
    }
  }

  /** Waits until the poller has taken the update in and both lanes have answered it. */
  async #answered(updateId: number): Promise<void> {
    await this.client.taken(updateId + 1)
    await this.core.telegram.idle()
  }
}
