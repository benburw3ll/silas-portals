// Plugins' Telegram commands (ADR-0014): which plugin answers a slash command, which one claims a
// whole plain message or a photo (#211) before the assistant sees it, and their replies as
// Telegram messages. Also the portals that keep every photo a door fetched (ADR-0041), and every
// video and file (ADR-0078). Every plugin's commands answer. Logs name the command, never the
// message, its argument or the reply.
import {
  ActionError,
  KEEP_FILE_TIMEOUT_MS,
  KEEP_PHOTO_TIMEOUT_MS,
  MAX_BUTTON_DATA_BYTES,
  type CommandReply,
  type IncomingFile,
  type IncomingPhoto,
  type PluginContext,
} from '@silas/sdk'
import { abortable, timedOut } from '../abort.ts'
import type { SentNote } from '../assistant/notes.ts'
import { NEUTRAL_LINE, type Consent } from '../consent/consent.ts'
import { errFields, type Logger } from '../log.ts'
import type { PluginHost } from '../plugins/host.ts'
import { portalOffMessage, type PluginCommand } from '../plugins/registry.ts'
import { CORE_CALLBACK, esc, md2html, type Reply } from './format.ts'
import { portalMenus } from './menu.ts'

/** How long a plugin may take to decide on a plain message, before it goes to the assistant. */
const CLAIM_TIMEOUT_MS = 2_000

const utf8 = new TextEncoder()

/**
 * A command's reply as a Telegram message: its Markdown as HTML, its buttons as "wb:" data, and
 * its photo, if any (sendReply sends the text as its caption).
 */
export function toTelegram(reply: CommandReply): Reply {
  const buttons = (reply.buttons ?? [])
    .map((row) =>
      row.map((b) => {
        if (!b.command.startsWith('/')) {
          throw new Error(`a button's command must start with "/" (button "${b.text}")`)
        }
        const data = CORE_CALLBACK + b.command
        if (utf8.encode(data).length > MAX_BUTTON_DATA_BYTES) {
          throw new Error(
            `a button's command is over ${String(MAX_BUTTON_DATA_BYTES - CORE_CALLBACK.length)} bytes (button "${b.text}")`,
          )
        }
        return { text: b.text, callback_data: data }
      }),
    )
    .filter((row) => row.length > 0)
  return {
    text: md2html(reply.text),
    ...(buttons.length > 0 ? { buttons } : {}),
    ...(reply.photo === undefined ? {} : { photo: reply.photo }),
  }
}

export class PluginCommands {
  readonly #host: PluginHost
  readonly #log: Logger
  readonly #consent: Pick<Consent, 'forPortal'> | undefined

  /**
   * `consent` (#112): a portal with a class the owner keeps off Telegram answers there with one
   * neutral line, no photo and no button. The command bar, on the hub PC's screen, is never
   * limited. Without it every reply goes as written, as before #112.
   */
  constructor(host: PluginHost, log: Logger, consent?: Pick<Consent, 'forPortal'>) {
    this.#host = host
    this.#log = log.child({ component: 'telegram' })
    this.#consent = consent
  }

  /** The commands that answer: every plugin's. */
  #active(): PluginCommand[] {
    return this.#host.registry.commands
  }

  /** The plugin command named "quit" for /quit, if one answers now. */
  find(name: string): PluginCommand | undefined {
    return this.#active().find((c) => c.def.command === name)
  }

  /** What /<name> answers when it's a portal's that's switched off in this home (#201). */
  off(name: string): string | null {
    const def = this.#host.registry.offCommand(name)
    return def === undefined ? null : portalOffMessage(def)
  }

  /**
   * The first plugin command that claims this whole plain message, with the argument to run it
   * with; null when none does. A claim that fails or is slow counts as no claim.
   */
  async claim(
    text: string,
    signal: AbortSignal,
  ): Promise<{ command: PluginCommand; arg: string } | null> {
    if (text === '') return null
    for (const command of this.#active()) {
      const { def, pluginId } = command
      if (def.claim === undefined) continue
      const limited = AbortSignal.any([AbortSignal.timeout(CLAIM_TIMEOUT_MS), signal])
      try {
        const claiming = def.claim(text, this.#host.context(pluginId, limited))
        const arg = await abortable(claiming, limited)
        if (arg !== null) return { command, arg }
      } catch (err) {
        if (signal.aborted) throw err
        this.#log.warn(
          { err: timedOut(limited) ? undefined : errFields(err), command: command.def.command },
          timedOut(limited)
            ? 'a plugin command was too slow to check a message'
            : 'a plugin command failed to check a message',
        )
      }
    }
    return null
  }

  /**
   * The first plugin command that claims this photo (#211), with the argument to run it with;
   * null when none does. Like a text claim: one that fails or is slow counts as no claim, so the
   * photo still reaches Silas.
   */
  async claimPhoto(
    photo: IncomingPhoto,
    signal: AbortSignal,
  ): Promise<{ command: PluginCommand; arg: string } | null> {
    // A fallback claim (ADR-0041) is asked after every other one.
    const active = this.#active()
    const fallback = (c: PluginCommand) => c.def.photo?.fallback === true
    const ordered = [...active.filter((c) => !fallback(c)), ...active.filter(fallback)]
    for (const command of ordered) {
      const { def, pluginId } = command
      if (def.photo === undefined) continue
      const limited = AbortSignal.any([AbortSignal.timeout(CLAIM_TIMEOUT_MS), signal])
      try {
        const claiming = def.photo.claim(photo, this.#host.context(pluginId, limited))
        const arg = await abortable(claiming, limited)
        if (arg !== null) return { command, arg }
      } catch (err) {
        if (signal.aborted) throw err
        this.#log.warn(
          { err: timedOut(limited) ? undefined : errFields(err), command: command.def.command },
          timedOut(limited)
            ? 'a plugin command was too slow to check a photo'
            : 'a plugin command failed to check a photo',
        )
      }
    }
    return null
  }

  /** Whether any portal keeps photos (ADR-0041): without one, a photo nobody reads isn't fetched. */
  keepsPhotos(): boolean {
    return this.#host.registry.plugins.some((p) => p.keepPhoto !== null)
  }

  /**
   * Hands a photo a door fetched to every portal that keeps photos (ADR-0041), one at a time,
   * before any claim. One that fails or is slow is logged with its id and the error's name, and
   * changes nothing else. Throws only an abort.
   */
  async keepPhoto(photo: IncomingPhoto, signal: AbortSignal): Promise<void> {
    for (const plugin of this.#host.registry.plugins) {
      const keep = plugin.keepPhoto
      if (keep === null) continue
      const pluginId = plugin.manifest.id
      const limited = AbortSignal.any([AbortSignal.timeout(KEEP_PHOTO_TIMEOUT_MS), signal])
      const t0 = performance.now()
      try {
        const site = `${pluginId}.keepPhoto`
        const ctx = this.#host.context(pluginId, limited, undefined, undefined, site)
        await abortable(keep(photo, ctx), limited)
      } catch (err) {
        if (signal.aborted) throw err
        const error = timedOut(limited) ? 'timeout' : err instanceof Error ? err.name : typeof err
        const ms = Math.round(performance.now() - t0)
        this.#log.warn({ plugin: pluginId, error, ms }, 'a portal failed to keep a photo')
      }
    }
  }

  /** Whether any portal keeps videos and files (ADR-0078): without one, none is fetched. */
  keepsFiles(): boolean {
    return this.#host.registry.plugins.some((p) => p.keepFile !== null)
  }

  /**
   * Hands a video or file a door fetched to every portal that keeps files (ADR-0078), one at a
   * time; the first one's line is the reply, null when none answered. One that fails or is slow
   * is logged with its id and the error's name, and changes nothing else. Throws only an abort.
   */
  async keepFile(file: IncomingFile, signal: AbortSignal): Promise<string | null> {
    let line: string | null = null
    for (const plugin of this.#host.registry.plugins) {
      const keep = plugin.keepFile
      if (keep === null) continue
      const pluginId = plugin.manifest.id
      const limited = AbortSignal.any([AbortSignal.timeout(KEEP_FILE_TIMEOUT_MS), signal])
      const t0 = performance.now()
      try {
        const site = `${pluginId}.keepFile`
        const ctx = this.#host.context(pluginId, limited, undefined, undefined, site)
        const said = await abortable(keep(file, ctx), limited)
        line ??= said
      } catch (err) {
        if (signal.aborted) throw err
        const error = timedOut(limited) ? 'timeout' : err instanceof Error ? err.name : typeof err
        const ms = Math.round(performance.now() - t0)
        this.#log.warn({ plugin: pluginId, error, ms }, 'a portal failed to keep a file')
      }
    }
    return line
  }

  /** Runs a command under its time limit; its reply as a Telegram message. */
  async run(command: PluginCommand, arg: string, signal: AbortSignal): Promise<Reply> {
    return this.#shown(command, await this.reply(command, arg, signal))
  }

  /**
   * Runs a command as `run` does and answers its plain reply: the command bar's (#504), which
   * draws the Markdown itself and joins no conversation.
   */
  async reply(command: PluginCommand, arg: string, signal: AbortSignal): Promise<CommandReply> {
    return await this.#answer(command, signal, (ctx) => command.def.run(arg, ctx))
  }

  /** Runs a command on the photo it claimed (#211), as `run` does with text. */
  async runPhoto(
    command: PluginCommand,
    arg: string,
    photo: IncomingPhoto,
    signal: AbortSignal,
  ): Promise<Reply> {
    const handler = command.def.photo
    if (handler === undefined) throw new Error(`/${command.def.command} takes no photos`)
    const reply = await this.#answer(command, signal, (ctx) => handler.run(arg, photo, ctx))
    return this.#shown(command, reply)
  }

  /**
   * The reply of a command that has run, as a Telegram message. One that can't be made into a
   * message (a button built from data that came out over the limit) is an expected failure that
   * says the command ran: the door then offers no Try again, which would run it, and whatever
   * it wrote, a second time.
   */
  #shown(command: PluginCommand, written: CommandReply): Reply {
    try {
      return this.#telegram(command, written)
    } catch (err) {
      const name = command.def.command
      this.#log.error(
        { err: errFields(err), command: name },
        "a command ran, but its reply couldn't be shown",
      )
      throw new ActionError('bad_reply', `/${name} ran, but its reply could not be shown.`, 500)
    }
  }

  async #answer(
    command: PluginCommand,
    signal: AbortSignal,
    answer: (ctx: PluginContext) => Promise<CommandReply>,
  ): Promise<CommandReply> {
    const { def, pluginId } = command
    const limited = AbortSignal.any([AbortSignal.timeout(def.timeoutMs), signal])
    let reply: CommandReply
    try {
      // Noted like an action call, so one a crash cuts off is reported, not repeated (#202).
      const name = `/${def.command}`
      const call = { action: name, label: name, writes: true }
      reply = await this.#host.watched(call, limited, () =>
        abortable(
          answer(this.#host.context(pluginId, limited, undefined, undefined, name)),
          limited,
        ),
      )
    } catch (err) {
      if (timedOut(limited)) {
        throw new ActionError('timeout', `/${def.command} took too long to answer.`, 503)
      }
      if (err instanceof ActionError || signal.aborted) throw err
      // A fault, maybe after the command wrote: an expected failure that says so, so the door
      // offers no Try again, which would run the command, and its write, a second time.
      this.#log.error({ err: errFields(err), command: def.command }, 'a command failed')
      throw new ActionError(
        'command_failed',
        `/${def.command} failed, and may have saved part of it. Check before sending it again.`,
        500,
      )
    }
    return reply
  }

  /**
   * The reply as a Telegram message; once sent, it joins the owner's conversation (#208). A
   * portal whose class the owner keeps off Telegram answers with the neutral line alone (#112).
   */
  #telegram(command: PluginCommand, written: CommandReply): Reply {
    const { def, pluginId } = command
    const refusal = this.#consent?.forPortal(pluginId, ['telegram']) ?? null
    if (refusal !== null) {
      this.#log.info(
        { class: refusal.class, destination: refusal.to, command: def.command },
        "a command's reply went as a neutral line: the owner keeps its class off Telegram",
      )
    }
    // The yes to asking Silas stays: it is the owner's own caption that goes, not the portal's.
    const reply: CommandReply =
      refusal === null
        ? written
        : { text: NEUTRAL_LINE, ...(written.ask === true ? { ask: true as const } : {}) }
    // The next turn's model reads the note (#208): it keeps to the AI's cell too.
    const fromAi = refusal === null ? (this.#consent?.forPortal(pluginId, ['ai']) ?? null) : null
    if (fromAi !== null) {
      this.#log.info(
        { class: fromAi.class, destination: fromAi.to, command: def.command },
        "a command's note went as a neutral line: the owner keeps its class from the AI",
      )
    }
    const noted: CommandReply = fromAi === null ? reply : { text: NEUTRAL_LINE }
    const note: SentNote = {
      kind: 'reply',
      portal: pluginId,
      about: `/${def.command}`,
      text: noted.text,
      buttons: (noted.buttons ?? []).flat().map((b) => b.text),
      photo: noted.photo !== undefined,
    }
    // A claimed photo's yes to asking Silas (#1120) rides along; the door asks with the caption.
    return { ...toTelegram(reply), note, ...(reply.ask === true ? { ask: true as const } : {}) }
  }

  /**
   * The portals for /help, as Telegram HTML: each running one with its one line and its commands,
   * from the source the bot's menu uses (#203). Null when no portal runs.
   */
  help(): string | null {
    const portals = portalMenus(this.#host.registry.plugins).map((p) =>
      [
        `<b>${esc(p.name)}</b> — ${esc(p.description)}`,
        ...p.commands.map((c) => `/${c.command} — ${esc(c.description)}`),
      ].join('\n'),
    )
    return portals.length === 0 ? null : `<b>Portals</b>\n${portals.join('\n\n')}`
  }

  /** Every running portal's commands, from the source /help reads: the command bar's (#504). */
  list(): { command: string; description: string; portal: string; portalName: string }[] {
    return this.#host.registry.plugins.flatMap(({ manifest, commands }) =>
      commands
        .filter((c) => c.listed !== false)
        .map((c) => ({
          command: c.command,
          description: c.description,
          portal: manifest.id,
          portalName: manifest.name,
        })),
    )
  }
}
