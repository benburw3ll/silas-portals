// Alerts (ADR-0015): plugins (and core) declare them, raise and resolve them by key, and core
// sends them over its own Telegram bot with buttons that come back as "wa:<row id>:<button>".
// Core keeps one alert open per name and key, holds repeats back after a button press (snooze,
// mute until resolved) or within an alert's cooldown, and keeps each alert's switch and options.
// Logs carry alert names, statuses and timings, never a message's text or a key.
import {
  ActionError,
  ALERT_BUTTON_ID,
  ALERT_PHOTO_TYPES,
  MAX_ALERT_PHOTO_BYTES,
  MAX_BUTTON_DATA_BYTES,
  ownerOf,
  PLUGIN_ID,
  type AlertAnswer,
  type AlertDef,
  type AlertMessage,
  type AlertStatus,
  type PluginAlerts,
  type PluginContext,
  type PluginDef,
} from '@silas/sdk'
import { z } from 'zod'
import { abortable, timedOut } from '../abort.ts'
import type { Db } from '../db/client.ts'
import type { Logger } from '../log.ts'
import type { PluginHost } from '../plugins/host.ts'
import { portalOffMessage } from '../plugins/registry.ts'
import {
  TelegramError,
  TelegramNotConfigured,
  type SendPhoto,
  type TelegramClient,
  type TgMessage,
} from '../telegram/client.ts'
import type { AlertButtons } from '../telegram/dispatch.ts'
import {
  ALERT_CALLBACK,
  CAPTION_CHARS,
  esc,
  md2html,
  plain,
  sendReply,
  type Reply,
} from '../telegram/format.ts'
import { mayHaveLanded, sendFailure, trySend } from '../telegram/send.ts'
import type { TelegramStore } from '../telegram/store.ts'
import { AlertSettings, type AlertPatch, type AlertSetting } from './settings.ts'
import { AlertStore } from './store.ts'

/** The longest snooze a button may ask for: a week. */
const MAX_SNOOZE_MINUTES = 7 * 24 * 60

const PRESS = /^wa:(\d{1,15}):([a-z][a-z0-9_-]{0,23})$/

const MAX_KEY_CHARS = 200

const utf8 = new TextEncoder()

/** What core and plugin code need of the plugin host, without importing it (no cycle). */
export interface AlertHost {
  context(pluginId: string, signal: AbortSignal): PluginContext
  /** Notes the press like an action call, so one a crash cuts off is reported (#202). */
  watched?: PluginHost['watched']
}

/** One alert as GET /v1/alerts and `cli alerts list` show it. */
export interface AlertView {
  name: string
  /** The plugin's id, or "core". */
  owner: string
  title: string
  description: string
  on: boolean
  defaultOn: boolean
  options: Record<string, unknown>
  /** JSON Schema of the options, for the hub's fields. */
  schema: unknown
  /** Keys open, or held back after a press. */
  active: number
}

export interface AlertsView {
  /** Whether core's Telegram bot is on, with a chat to send to. */
  telegram: { on: boolean; chatSet: boolean }
  alerts: AlertView[]
}

/** Thrown by a malformed raise: a bug in the plugin, not something for the owner. */
class AlertMisuse extends Error {
  override name = 'AlertMisuse'
}

/** ctx.alerts for code that has none, such as a one-off export: it sends nothing. */
export const NO_ALERTS: PluginAlerts = {
  raise: () => Promise.resolve('no-telegram'),
  resolve: () => Promise.resolve(false),
  options: (alert) => Promise.resolve(alert.options.parse({})),
}

export class AlertService implements AlertButtons {
  readonly #defs = new Map<string, AlertDef>()
  readonly #store: AlertStore
  readonly #settings: AlertSettings
  readonly #telegram: TelegramStore
  readonly #client: TelegramClient
  readonly #host: () => AlertHost
  readonly #log: Logger
  readonly #now: () => Date
  readonly #off: (id: string) => PluginDef | undefined
  /** Raises and presses run one at a time, so two for one key can't both send. */
  #queue: Promise<unknown> = Promise.resolve()

  constructor(deps: {
    /** Every alert: the plugins' (registry.alerts) and core's own. */
    defs: readonly AlertDef[]
    db: Db
    telegram: TelegramStore
    client: TelegramClient
    host: () => AlertHost
    log: Logger
    now?: () => Date
    /** The portal with this id when it's switched off in this home (#201); none by default. */
    off?: (id: string) => PluginDef | undefined
  }) {
    this.#off = deps.off ?? (() => undefined)
    for (const def of deps.defs) {
      const owner = ownerOf(def.name)
      if (owner !== 'core' && !PLUGIN_ID.test(owner)) {
        throw new Error(`Alert "${def.name}" must belong to a plugin or to core.`)
      }
      if (this.#defs.has(def.name)) throw new Error(`Alert "${def.name}" is defined twice.`)
      this.#defs.set(def.name, def)
    }
    this.#store = new AlertStore(deps.db)
    this.#settings = new AlertSettings(deps.db)
    this.#telegram = deps.telegram
    this.#client = deps.client
    this.#host = deps.host
    this.#log = deps.log.child({ component: 'alerts' })
    this.#now = deps.now ?? (() => new Date())
  }

  def(name: string): AlertDef | undefined {
    return this.#defs.get(name)
  }

  /** The longest any alert's button may take to answer: the Telegram lane's bound for a press. */
  limitMs(): number {
    return Math.max(0, ...[...this.#defs.values()].map((d) => d.buttonTimeoutMs))
  }

  /** ctx.alerts for one plugin (or "core"): only its own alerts. */
  forOwner(owner: string): PluginAlerts {
    const own = (alert: AlertDef): AlertDef => {
      if (ownerOf(alert.name) !== owner || this.#defs.get(alert.name) !== alert) {
        throw new AlertMisuse(
          `"${owner}" can't use alert "${alert.name}": it isn't one of its own.`,
        )
      }
      return alert
    }
    return {
      raise: (alert, key, message) => this.#serial(() => this.#raise(own(alert), key, message)),
      resolve: (alert, key, message) => this.#serial(() => this.#resolve(own(alert), key, message)),
      options: async (alert) => alert.options.parse((await this.#settings.get(own(alert))).options),
    }
  }

  #serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(task)
    this.#queue = run.catch(() => undefined)
    return run
  }

  async #raise(def: AlertDef, key: string, message: AlertMessage): Promise<AlertStatus> {
    checkKey(key)
    const buttons = message.buttons ?? []
    for (const b of buttons.flat()) {
      if (!ALERT_BUTTON_ID.test(b.id)) {
        throw new AlertMisuse(
          `Alert "${def.name}": button id "${b.id}" isn't a short lowercase id.`,
        )
      }
    }
    if (message.photo !== undefined) {
      if (!ALERT_PHOTO_TYPES.includes(message.photo.mediaType)) {
        throw new AlertMisuse(`Alert "${def.name}": photos must be JPEG or PNG.`)
      }
      if (message.photo.data.length > MAX_ALERT_PHOTO_BYTES) {
        throw new AlertMisuse(`Alert "${def.name}": the photo is over 10 MB.`)
      }
    }
    const status = await this.#decide(def, key)
    if (status !== null) return this.#logged(def, status)

    const telegram = await this.#telegram.get()
    if (telegram.mode !== 'on' || telegram.chatId === null) return this.#logged(def, 'no-telegram')
    const chat = telegram.chatId

    const now = this.#now()
    await this.#store.prune(now)
    const previous = await this.#store.find(def.name, key)
    const id = await this.#store.open(def.name, key, now)
    try {
      await this.#send(chat, id, message)
    } catch (err) {
      if (mayHaveLanded(err)) {
        // It may be in the chat already: kept as sent, so the next raise doesn't send it twice.
        this.#log.warn(
          { alert: def.name, ...sendFailure(err) },
          'an alert may have been sent; kept as sent',
        )
        return this.#logged(def, 'sent')
      }
      await this.#store.restore(id, previous)
      if (err instanceof TelegramNotConfigured) return this.#logged(def, 'no-telegram')
      this.#log.warn(
        { err, alert: def.name, code: err instanceof TelegramError ? err.code : undefined },
        'an alert could not be sent',
      )
      return this.#logged(def, 'failed')
    }
    return this.#logged(def, 'sent')
  }

  /** Why nothing should be sent now, or null to send. */
  async #decide(def: AlertDef, key: string): Promise<AlertStatus | null> {
    if (!(await this.#settings.get(def)).on) return 'off'
    const row = await this.#store.find(def.name, key)
    if (row === undefined) return null
    const now = this.#now()
    if (row.state === 'open') return 'open'
    if (row.state === 'answered') {
      if (row.muted) return 'muted'
      if (row.snoozedUntil !== null && Date.parse(row.snoozedUntil) > now.getTime()) {
        return 'snoozed'
      }
    }
    if (def.cooldownMs > 0 && now.getTime() - Date.parse(row.sentAt) < def.cooldownMs) {
      return 'cooldown'
    }
    return null
  }

  /**
   * A sent alert is logged at info. Plugins raise on every poll while a condition holds (Hue's
   * every 10 seconds), so "already open", "held back", "off" and the like are debug.
   */
  #logged(def: AlertDef, status: AlertStatus): AlertStatus {
    const line = { alert: def.name, status }
    if (status === 'sent') this.#log.info(line, 'alert raised')
    else this.#log.debug(line, 'alert raised')
    return status
  }

  /** Sends the message, its buttons carrying the row id; a photo carries the text as caption. */
  async #send(chat: number, id: number, message: AlertMessage): Promise<void> {
    const rows = (message.buttons ?? [])
      .map((row) =>
        row.map((b) => {
          const data = `${ALERT_CALLBACK}${String(id)}:${b.id}`
          if (utf8.encode(data).length > MAX_BUTTON_DATA_BYTES) {
            throw new AlertMisuse(`button "${b.id}" doesn't fit Telegram's 64 bytes`)
          }
          return { text: b.text, callback_data: data }
        }),
      )
      .filter((row) => row.length > 0)
    const keyboard = rows.length > 0 ? { inline_keyboard: rows } : undefined
    const html = md2html(message.text)
    // One try each, with its time limit: a failed alert is raised again by its plugin, and
    // retrying alerts is #209's.
    const once = { retry: false, silent: message.silent === true }
    if (message.photo === undefined) {
      await sendReply(
        this.#client,
        chat,
        { text: html, ...(rows.length > 0 ? { buttons: rows } : {}) },
        once,
      )
      return
    }
    const base = {
      chat_id: chat,
      photo: message.photo,
      ...(keyboard === undefined ? {} : { reply_markup: keyboard }),
      ...(once.silent ? { disable_notification: true } : {}),
    }
    const photo = (body: SendPhoto) =>
      trySend('photo', (signal) => this.#client.sendPhoto(body, signal), once)
    // Cutting HTML can break a tag; Telegram then refuses it and the plain text goes instead.
    const caption = (text: string) =>
      text.length <= CAPTION_CHARS ? text : `${text.slice(0, CAPTION_CHARS - 1)}…`
    try {
      await photo({ ...base, caption: caption(html), parse_mode: 'HTML' })
    } catch (err) {
      if (!(err instanceof TelegramError && /parse entities/i.test(err.message))) throw err
      await photo({ ...base, caption: caption(plain(html)) })
    }
  }

  async #resolve(def: AlertDef, key: string, message?: { text: string }): Promise<boolean> {
    checkKey(key)
    const row = await this.#store.find(def.name, key)
    if (row === undefined || row.state === 'resolved') return false
    await this.#store.resolve(row.id, this.#now())
    this.#log.info({ alert: def.name }, 'alert resolved')
    if (message !== undefined && (await this.#settings.get(def)).on) {
      const telegram = await this.#telegram.get()
      if (telegram.mode === 'on' && telegram.chatId !== null) {
        await sendReply(
          this.#client,
          telegram.chatId,
          { text: md2html(message.text) },
          { retry: false },
        ).catch((err: unknown) => {
          this.#log.warn({ err, alert: def.name }, 'a resolved alert could not be sent')
        })
      }
    }
    return true
  }

  /**
   * A press of one of the alerts' buttons ("wa:<id>:<button>") in the allowed chat: the alert's
   * onButton answers with the plugin's context, and its text replaces the message.
   */
  async press(
    chat: number,
    message: TgMessage | undefined,
    data: string,
    signal: AbortSignal,
  ): Promise<void> {
    await this.#serial(() => this.#press(chat, message, data, signal))
  }

  async #press(
    chat: number,
    message: TgMessage | undefined,
    data: string,
    signal: AbortSignal,
  ): Promise<void> {
    const t0 = performance.now()
    const say = (text: string, apart = false) => this.#reply(chat, message, text, apart)
    const m = PRESS.exec(data)
    const row = m === null ? undefined : await this.#store.byId(Number(m[1]))
    const def = row === undefined ? undefined : this.#defs.get(row.name)
    const off = row === undefined || def !== undefined ? undefined : this.#off(ownerOf(row.name))
    if (off !== undefined) {
      // Its portal is switched off (#201): said apart, so the buttons stay for when it's back.
      this.#log.info({}, "an alert button's portal is off")
      await say(esc(portalOffMessage(off)), true)
      return
    }
    if (m === null || row === undefined || def === undefined) {
      this.#log.info({ found: row !== undefined }, 'an alert button had nothing to answer')
      await say('⌛ That alert has expired.')
      return
    }
    const button = m[2] ?? ''
    const limited = AbortSignal.any([AbortSignal.timeout(def.buttonTimeoutMs), signal])
    let answer: AlertAnswer
    try {
      const host = this.#host()
      const run = () =>
        abortable(
          def.onButton({ key: row.key, button }, host.context(ownerOf(def.name), limited)),
          limited,
        )
      const call = { action: def.name, label: `“${button}” on an alert`, writes: true }
      answer = checkAnswer(await (host.watched?.(call, limited, run) ?? run()))
    } catch (err) {
      const ms = Math.round(performance.now() - t0)
      if (err instanceof ActionError) {
        this.#log.info({ alert: def.name, button, code: err.code, ms }, 'alert button refused')
        await say(`⚠️ ${esc(err.message)}`, true)
      } else if (timedOut(limited)) {
        this.#log.warn({ alert: def.name, button, ms }, 'an alert button took too long')
        await say('⚠️ That took too long. Try again in a moment.', true)
      } else {
        this.#log.error({ err, alert: def.name, button, ms }, 'an alert button failed')
        await say("⚠️ Something went wrong. The details are in core's log.", true)
      }
      return
    }
    const now = this.#now()
    if (answer.resolve === true) {
      await this.#store.resolve(row.id, now)
    } else {
      const minutes = answer.snoozeMinutes
      await this.#store.answer(
        row.id,
        {
          snoozedUntil: minutes === undefined ? null : new Date(now.getTime() + minutes * 60_000),
          muted: answer.mute === true,
        },
        now,
      )
    }
    this.#log.info(
      { alert: def.name, button, ms: Math.round(performance.now() - t0) },
      'alert button answered',
    )
    await this.#reply(chat, message, md2html(answer.text))
  }

  /**
   * Puts the text in place of the pressed message (its caption for a photo), which drops its
   * buttons, as v0.1 does. With `apart`, or when there's no message to edit or the edit fails,
   * sends it as a message of its own instead.
   */
  async #reply(
    chat: number,
    message: TgMessage | undefined,
    html: string,
    apart = false,
  ): Promise<void> {
    if (!apart && message !== undefined) {
      const caption = message.photo !== undefined
      const body = { chat_id: chat, message_id: message.message_id, text: html }
      try {
        await this.#client.editMessage({ ...body, parse_mode: 'HTML' }, caption)
        return
      } catch (err) {
        if (err instanceof TelegramError && /parse entities/i.test(err.message)) {
          const edited = await this.#client
            .editMessage({ ...body, text: plain(html) }, caption)
            .then(
              () => true,
              () => false,
            )
          if (edited) return
        }
        this.#log.warn({ err }, 'could not edit an alert; sending the answer instead')
      }
    }
    const reply: Reply = { text: html }
    await sendReply(this.#client, chat, reply).catch((err: unknown) => {
      this.#log.warn({ err }, 'could not send an alert answer')
    })
  }

  /** Every alert, for GET /v1/alerts and the command line. */
  async view(): Promise<AlertsView> {
    const telegram = await this.#telegram.get()
    const active = await this.#store.active()
    const alerts: AlertView[] = []
    for (const def of this.#defs.values()) {
      alerts.push(await this.#viewOf(def, active.get(def.name) ?? 0))
    }
    return { telegram: { on: telegram.mode === 'on', chatSet: telegram.chatId !== null }, alerts }
  }

  async #viewOf(def: AlertDef, active: number): Promise<AlertView> {
    const owner = ownerOf(def.name)
    const setting: AlertSetting = await this.#settings.get(def)
    return {
      name: def.name,
      owner,
      title: def.title,
      description: def.description,
      on: setting.on,
      defaultOn: def.defaultOn,
      options: setting.options,
      schema: z.toJSONSchema(def.options, { io: 'input' }),
      active,
    }
  }

  /** PATCH /v1/alerts/<name>: switches it, or changes some of its options. */
  async update(name: string, patch: AlertPatch): Promise<AlertView | null> {
    const def = this.#defs.get(name)
    if (def === undefined) return null
    await this.#settings.update(def, patch, this.#now())
    this.#log.info(
      { alert: name, on: patch.on, options: Object.keys(patch.options ?? {}) },
      'alert settings changed',
    )
    return this.#viewOf(def, (await this.#store.active()).get(name) ?? 0)
  }
}

function checkKey(key: string): void {
  if (key === '' || key.length > MAX_KEY_CHARS) {
    throw new AlertMisuse(`An alert key must be 1–${String(MAX_KEY_CHARS)} characters.`)
  }
}

function checkAnswer(answer: AlertAnswer): AlertAnswer {
  const minutes = answer.snoozeMinutes
  if (
    minutes !== undefined &&
    !(Number.isFinite(minutes) && minutes > 0 && minutes <= MAX_SNOOZE_MINUTES)
  ) {
    throw new AlertMisuse(
      `snoozeMinutes must be more than 0 and at most ${String(MAX_SNOOZE_MINUTES)}.`,
    )
  }
  if (answer.text.trim() === '') throw new AlertMisuse('an alert answer needs a text')
  return answer
}
