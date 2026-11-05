// A plugin's Telegram command (ADR-0014): "/<command> <arg>", the buttons under its replies, and,
// optionally, whole plain messages it claims. Core answers these without the assistant, so they
// cost no AI unless the command itself calls ctx.ai. A command's reply is light Markdown that
// core turns into Telegram's HTML, so plugins never write HTML.
import type { AlertPhotoType } from './alert.ts'
import type { PluginContext } from './context.ts'

/** A command's name, without the slash: Telegram's own rule ("quit" for /quit). */
export const COMMAND_NAME = /^[a-z][a-z0-9_]{0,31}$/

/** Telegram's limit for a button's data, which core sends as "wb:" plus the button's command. */
export const MAX_BUTTON_DATA_BYTES = 64

export const DEFAULT_COMMAND_TIMEOUT_MS = 30_000

export interface CommandButton {
  /** What the button shows. */
  text: string
  /** The command it runs when pressed, slash included: "/quit had 3". */
  command: string
}

/** A JPEG or PNG photo in a reply, at most 10 MB (MAX_ALERT_PHOTO_BYTES), as alerts send them. */
export interface CommandPhoto {
  mediaType: AlertPhotoType
  data: Uint8Array
}

export interface CommandReply {
  /** Light Markdown: **bold**, `code` and "- " bullets. Everything else is shown as written. */
  text: string
  /** Rows of buttons under the reply. */
  buttons?: CommandButton[][]
  /**
   * A photo (a doorbell snapshot): sent as one photo with the text as its caption and the buttons
   * under it. A text over Telegram's 1,024-character caption follows the photo as its own message.
   */
  photo?: CommandPhoto
}

export interface CommandDef {
  /** "quit" for /quit. Unique across plugins, and never one of core's own commands. */
  readonly command: string
  /** One line, for /help. */
  readonly description: string
  readonly timeoutMs: number
  /** Answers "/<command> <arg>" (arg is "" when there is none), and its buttons. */
  run(arg: string, ctx: PluginContext): Promise<CommandReply>
  /**
   * Takes a whole plain message away from the assistant: the argument to run with, or null to
   * leave the message alone. Claim only exact matches (a name, a keyword), never sentences, and
   * answer fast: every plain message waits for this.
   */
  claim?(text: string, ctx: PluginContext): Promise<string | null>
}

export function defineCommand(def: {
  command: string
  description: string
  timeoutMs?: number
  run: (arg: string, ctx: PluginContext) => CommandReply | Promise<CommandReply>
  claim?: (text: string, ctx: PluginContext) => string | null | Promise<string | null>
}): CommandDef {
  if (!COMMAND_NAME.test(def.command)) {
    throw new Error(
      `Command "${def.command}" must be lowercase letters, digits and "_", at most 32, without the slash.`,
    )
  }
  const { run, claim } = def
  return {
    command: def.command,
    description: def.description,
    timeoutMs: def.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS,
    run: async (arg, ctx) => await run(arg, ctx),
    ...(claim === undefined ? {} : { claim: async (text, ctx) => await claim(text, ctx) }),
  }
}
