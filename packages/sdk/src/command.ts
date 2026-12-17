// A plugin's Telegram command (ADR-0014): "/<command> <arg>", the buttons under its replies, and,
// optionally, whole plain messages and photos it claims (#211). Core answers these without the
// assistant, so they cost no AI unless the command itself calls ctx.ai. A command's reply is
// light Markdown that core turns into Telegram's HTML, so plugins never write HTML.
import { ActionError } from './action.ts'
import type { AlertPhotoType } from './alert.ts'
import type { ImageBlobType } from './blobs.ts'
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
  /**
   * A claimed photo's reply only (#1120): true hands the photo and the owner's own caption to
   * Silas once this reply is sent, when the caption asked something the portal doesn't answer
   * itself ("candid, what should I change"). Core then runs one assistant turn, under the AI caps,
   * on the caption exactly as the owner sent it, never on a portal's words; a photo with no caption
   * asks nothing, and on any other reply it is ignored. Leave it out when the caption asked
   * nothing, so no AI is spent.
   */
  ask?: true
}

export interface CommandDef {
  /** "quit" for /quit. Unique across plugins, and never one of core's own commands. */
  readonly command: string
  /** One line, for /help. */
  readonly description: string
  readonly timeoutMs: number
  /**
   * False for an alias that still answers when typed but is left out of the bot's menu, /help and
   * the command bar's list (#1499); its main command's description names it.
   */
  readonly listed?: boolean
  /** Answers "/<command> <arg>" (arg is "" when there is none), and its buttons. */
  run(arg: string, ctx: PluginContext): Promise<CommandReply>
  /**
   * Takes a whole plain message away from the assistant: the argument to run with, or null to
   * leave the message alone. Claim only exact matches (a name, a keyword), never sentences, and
   * answer fast: every plain message waits for this.
   */
  claim?(text: string, ctx: PluginContext): Promise<string | null>
  /** Photos this command takes before Silas sees them (#211). */
  readonly photo?: PhotoClaim
}

/**
 * A photo the owner sent through a door (#211). Core holds it in memory only: it is gone once the
 * command has answered, unless the command keeps it with `ctx.blobs`.
 */
export interface IncomingPhoto {
  /** Told from the bytes themselves. */
  mediaType: ImageBlobType
  data: Uint8Array
  width: number
  height: number
  /** The photo's caption, trimmed; "" when it has none. */
  caption: string
}

/**
 * A video or another file the owner sent through a door (ADR-0078). Core holds it in memory only
 * and hands it to the portals that keep files; nothing else reads it, and no AI sees it.
 */
export interface IncomingFile {
  /** A video (Telegram's video or video note) or any other file (a document, an audio file). */
  kind: 'video' | 'file'
  data: Uint8Array
  /**
   * The file's name as the sender's app gave it, cut to a safe plain name; "" when it had none.
   * Never a path: only for showing and for the name it is saved under.
   */
  name: string
  /** The type Telegram says it is ("application/pdf"); a hint only, never trusted to open it. */
  mediaType: string
  /** A video's size and length, when Telegram gave them; 0 otherwise. */
  width: number
  height: number
  seconds: number
  /** The caption, trimmed; "" when it has none. */
  caption: string
}

/**
 * How a command takes a photo away from Silas, at no AI cost. `claim` follows the rules of a text
 * claim: decide by the caption, on an exact keyword, never a sentence, or by the portal's own open
 * request (an ask it sent that is still open, #686), and answer fast (2 seconds at most, no AI; a
 * slow or failing claim counts as none, and the photo goes to Silas).
 */
export interface PhotoClaim {
  /** The argument to run with, or null to leave the photo alone. */
  claim(photo: IncomingPhoto, ctx: PluginContext): Promise<string | null>
  /** Answers a claimed photo, under the command's time limit. */
  run(arg: string, photo: IncomingPhoto, ctx: PluginContext): Promise<CommandReply>
  /**
   * Asked after every other portal's claim (ADR-0041): for a portal that takes what no other
   * wants, such as Photos with a photo that has no caption.
   */
  readonly fallback: boolean
}

export function defineCommand(def: {
  command: string
  description: string
  timeoutMs?: number
  /** false: an alias, answered but never listed (#1499). */
  listed?: false
  run: (arg: string, ctx: PluginContext) => CommandReply | Promise<CommandReply>
  claim?: (text: string, ctx: PluginContext) => string | null | Promise<string | null>
  photo?: {
    claim: (photo: IncomingPhoto, ctx: PluginContext) => string | null | Promise<string | null>
    fallback?: boolean
    run: (
      arg: string,
      photo: IncomingPhoto,
      ctx: PluginContext,
    ) => CommandReply | Promise<CommandReply>
  }
}): CommandDef {
  if (!COMMAND_NAME.test(def.command)) {
    throw new Error(
      `Command "${def.command}" must be lowercase letters, digits and "_", at most 32, without the slash.`,
    )
  }
  const { run, claim, photo } = def
  return {
    command: def.command,
    description: def.description,
    timeoutMs: def.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS,
    ...(def.listed === false ? { listed: false } : {}),
    run: async (arg, ctx) => await run(arg, ctx),
    ...(claim === undefined ? {} : { claim: async (text, ctx) => await claim(text, ctx) }),
    ...(photo === undefined
      ? {}
      : {
          photo: {
            claim: async (p, ctx) => await photo.claim(p, ctx),
            run: async (arg, p, ctx) => await photo.run(arg, p, ctx),
            fallback: photo.fallback ?? false,
          },
        }),
  }
}

/**
 * A command's reply from `work`, with a refusal the owner should read (an ActionError: "⚠️" and
 * its message) as the reply too. Anything else is thrown on, for core to log.
 */
export async function answering(work: () => Promise<CommandReply>): Promise<CommandReply> {
  try {
    return await work()
  } catch (err) {
    if (err instanceof ActionError) return { text: `⚠️ ${err.message}` }
    throw err
  }
}
