// A plugin's alerts (ADR-0015): messages core pushes to the owner over Telegram when something
// needs attention ("the kitchen has been on for 3 hours"), with buttons whose presses come back
// to the plugin. Core keeps one alert open per name and key, holds repeats back (snooze, mute,
// cooldown), keeps each alert's on/off switch and options, and sends through its own bot.
import { z } from 'zod'
import type { PluginContext } from './context.ts'
import { assertQualifiedName } from './names.ts'

/** A button's id: short, so "wa:<row id>:<button>" fits Telegram's 64 bytes. */
export const ALERT_BUTTON_ID = /^[a-z][a-z0-9_-]{0,23}$/

export const ALERT_PHOTO_TYPES = ['image/jpeg', 'image/png'] as const
export type AlertPhotoType = (typeof ALERT_PHOTO_TYPES)[number]

/** Telegram's limit for a photo, well above a camera snapshot. */
export const MAX_ALERT_PHOTO_BYTES = 10 * 1024 * 1024

export const DEFAULT_ALERT_BUTTON_TIMEOUT_MS = 30_000

export interface AlertButton {
  /** What the button shows. */
  text: string
  /** What the plugin's onButton is told was pressed: lowercase, at most 24 characters. */
  id: string
}

export interface AlertMessage {
  /** Light Markdown, as in command replies: **bold**, `code` and "- " bullets. */
  text: string
  /** Rows of buttons under the message. */
  buttons?: AlertButton[][]
  /** A photo sent with the text as its caption (a doorbell snapshot). */
  photo?: { mediaType: AlertPhotoType; data: Uint8Array }
  /** Delivered without a sound: news the owner needn't hear at once. */
  silent?: boolean
}

/**
 * What `raise` did. Only "sent" sent a message:
 * - "open": an alert for this key is waiting for a button press or a resolve;
 * - "snoozed" and "muted": a button press held this key back (for a while, or until resolved);
 * - "cooldown": the last message for this key was sent too recently;
 * - "off": the owner switched the alert off;
 * - "no-telegram": core's Telegram bot is off or has no chat yet;
 * - "failed": Telegram refused it. Nothing is recorded, so the next raise tries again.
 */
export const ALERT_STATUSES = [
  'sent',
  'open',
  'snoozed',
  'muted',
  'cooldown',
  'off',
  'no-telegram',
  'failed',
] as const
export type AlertStatus = (typeof ALERT_STATUSES)[number]

/** A button press, as onButton gets it. */
export interface AlertPress {
  /** The key the alert was raised with. */
  key: string
  /** The id of the button pressed. */
  button: string
}

/** What a press did. Core puts `text` in place of the alert's message, without its buttons. */
export interface AlertAnswer {
  /** Light Markdown, as in the alert. */
  text: string
  /** Hold the next alert for this key back for this many minutes. */
  snoozeMinutes?: number
  /** Hold every alert for this key back until the plugin resolves it. */
  mute?: boolean
  /** The alert is over (the room was turned off): the next raise for this key starts afresh. */
  resolve?: boolean
}

export interface AlertDef<O extends z.ZodObject = z.ZodObject> {
  /** "<plugin>.<name>", like "hue.onTooLong". */
  readonly name: string
  /** A few words for the owner's alert settings. */
  readonly title: string
  /** One sentence on when it fires. */
  readonly description: string
  /**
   * Settings the owner can change, such as how many hours count as too long: numbers and
   * switches only, each with a default.
   */
  readonly options: O
  /** Whether it's on before the owner says otherwise. */
  readonly defaultOn: boolean
  /** The shortest gap between two messages for one key, even after a resolve. */
  readonly cooldownMs: number
  readonly buttonTimeoutMs: number
  /**
   * Nothing answers it (no buttons, never resolved, such as one alert per doorbell event): core
   * closes it as soon as it goes, so it never counts as waiting (#1191). Off by default.
   */
  readonly closeOnSend?: boolean
  /** Answers a press of one of the alert's buttons, with the plugin's own context. */
  onButton(press: AlertPress, ctx: PluginContext): Promise<AlertAnswer>
}

/** ctx.alerts: raise and resolve the plugin's own alerts. */
export interface PluginAlerts {
  /**
   * Sends the alert for `key` unless one is already open for it, or it is held back. Keys are
   * ids (a room's, an event's), never personal text: they're kept in core's database.
   */
  raise(alert: AlertDef, key: string, message: AlertMessage): Promise<AlertStatus>
  /**
   * Ends the alert for `key` (the room was turned off), so the next raise sends again. With a
   * text, also sends that as a message, but only if an alert was open or held back. Answers
   * whether one was.
   */
  resolve(alert: AlertDef, key: string, message?: { text: string }): Promise<boolean>
  /** The alert's options as the owner has them now, defaults filled in. */
  options<O extends z.ZodObject>(alert: AlertDef<O>): Promise<z.output<O>>
}

/** The JSON types an option may have. */
const OPTION_TYPES: ReadonlySet<string> = new Set(['number', 'integer', 'boolean'])

export function defineAlert<O extends z.ZodObject = z.ZodObject>(def: {
  name: string
  title: string
  description: string
  options?: O
  defaultOn?: boolean
  cooldownMs?: number
  buttonTimeoutMs?: number
  closeOnSend?: boolean
  onButton?: (press: AlertPress, ctx: PluginContext) => AlertAnswer | Promise<AlertAnswer>
}): AlertDef<O> {
  assertQualifiedName('Alert', def.name)
  const options = def.options ?? (z.object({}) as unknown as O)
  const schema = z.toJSONSchema(options, { io: 'input' }) as {
    properties?: Record<string, { type?: unknown }>
  }
  for (const [field, prop] of Object.entries(schema.properties ?? {})) {
    if (typeof prop.type !== 'string' || !OPTION_TYPES.has(prop.type)) {
      throw new Error(`Alert "${def.name}": option "${field}" must be a number or a boolean.`)
    }
  }
  if (!options.safeParse({}).success) {
    throw new Error(`Alert "${def.name}": every option needs a default.`)
  }
  const { onButton } = def
  return {
    name: def.name,
    title: def.title,
    description: def.description,
    options,
    defaultOn: def.defaultOn ?? true,
    cooldownMs: def.cooldownMs ?? 0,
    buttonTimeoutMs: def.buttonTimeoutMs ?? DEFAULT_ALERT_BUTTON_TIMEOUT_MS,
    ...(def.closeOnSend === true ? { closeOnSend: true } : {}),
    onButton: async (press, ctx) => {
      if (onButton === undefined) {
        throw new Error(`Alert "${def.name}" has buttons but no onButton.`)
      }
      return await onButton(press, ctx)
    },
  }
}
