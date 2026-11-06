// Alerts (ADR-0015): plugins (and core) declare them, raise and resolve them by key, and core
// sends them over its own Telegram bot with buttons that come back as "wa:<row id>:<button>".
// Core keeps one alert open per name and key, holds repeats back after a button press (snooze,
// mute until resolved) or within an alert's cooldown, and keeps each alert's switch and options.
// Logs carry alert names, statuses and timings, never a message's text or a key.
//
// Delivery (#209), once an alert should go: in the owner's quiet hours it goes, waits until they
// end or is dropped, as its `quiet` setting says; past the ceiling per hour it's folded into one
// silent summary, sent when the hour allows; and a send that surely did not land (ADR-0024) is
// tried once more after ALERT_RETRY_MS, unless the alert has expired by then. A send that may
// have landed counts as sent and is never resent. With no quiet hours and no ceiling set, alerts
// go as they always did. The `core.alerts` job ticks every 10 seconds to send what waits.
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
import type { ScheduledJob } from '../jobs/scheduler.ts'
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
  split,
  type Reply,
} from '../telegram/format.ts'
import { mayHaveLanded, sendFailure, surelyNotLanded, trySend } from '../telegram/send.ts'
import type { TelegramStore } from '../telegram/store.ts'
import { systemTimeZone } from '../time.ts'
import { AlertDelivery, inQuietHours, type Delivery } from './delivery.ts'
import { Outbox, type Waiting } from './outbox.ts'
import { AlertSettings, type AlertPatch, type AlertSetting } from './settings.ts'
import { AlertStore } from './store.ts'

/** How long after a send that surely did not land its one retry goes, at the soonest. */
export const ALERT_RETRY_MS = 30_000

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
  /** What it does when raised in quiet hours (#209). */
  quiet: AlertSetting['quiet']
}

export interface AlertsView {
  /** Whether core's Telegram bot is on, with a chat to send to. */
  telegram: { on: boolean; chatSet: boolean }
  /** Quiet hours, the ceiling per hour and the retry's expiry (#209). */
  delivery: Delivery
  /** Alerts held for quiet hours, waiting for their retry, or folded into the next summary. */
  waiting: { held: number; retrying: number; folded: number }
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
  readonly #delivery: AlertDelivery
  readonly #outbox: Outbox
  readonly #telegram: TelegramStore
  readonly #client: TelegramClient
  readonly #host: () => AlertHost
  readonly #log: Logger
  readonly #now: () => Date
  readonly #timeZone: () => string
  readonly #portalName: (id: string) => string
  readonly #off: (id: string) => PluginDef | undefined
  /** Raises and presses run one at a time, so two for one key can't both send. */
  #queue: Promise<unknown> = Promise.resolve()
  /** After a summary surely didn't land: not again before this time (epoch ms). */
  #summaryNotBefore = 0

  constructor(deps: {
    /** Every alert: the plugins' (registry.alerts) and core's own. */
    defs: readonly AlertDef[]
    db: Db
    telegram: TelegramStore
    client: TelegramClient
    host: () => AlertHost
    log: Logger
    now?: () => Date
    /** The owner's time zone, which quiet hours are read in; the machine's by default. */
    timeZone?: () => string
    /** A portal's name for the summary; its id by default. */
    portalName?: (id: string) => string
    /** The portal with this id when it's switched off in this home (#201); none by default. */
    off?: (id: string) => PluginDef | undefined
  }) {
    this.#off = deps.off ?? (() => undefined)
    this.#timeZone = deps.timeZone ?? systemTimeZone
    this.#portalName = deps.portalName ?? ((id) => id)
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
    this.#delivery = new AlertDelivery(deps.db)
    this.#outbox = new Outbox(deps.db)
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
    const chat = await this.#chat()
    if (chat === null) return this.#logged(def, 'no-telegram')
    await this.#outbox.load()
    return this.#deliver(def, key, message, chat, { since: this.#now().getTime(), retry: false })
  }

  /** Core's chat, while its Telegram is on; else null. */
  async #chat(): Promise<number | null> {
    const telegram = await this.#telegram.get()
    return telegram.mode === 'on' && telegram.chatId !== null ? telegram.chatId : null
  }

  /**
   * An alert that should go: held or dropped in quiet hours, folded past the ceiling, or sent.
   * `since` is when it was raised (or released after quiet hours), which its expiry counts
   * from; `retry` says this is its one retry, so a failure is final.
   */
  async #deliver(
    def: AlertDef,
    key: string,
    message: AlertMessage,
    chat: number,
    opts: { since: number; retry: boolean },
  ): Promise<AlertStatus> {
    const now = this.#now()
    const t = now.getTime()
    const delivery = await this.#delivery.get()
    if (inQuietHours(delivery.quietHours, now, this.#timeZone())) {
      const { quiet } = await this.#settings.get(def)
      if (quiet !== 'send') {
        const before = this.#outbox.take(def.name, key)
        // The latest message for the key waits; a raise every poll doesn't pile up, and only a
        // change is written.
        if (quiet === 'hold') {
          this.#outbox.put({ kind: 'held', name: def.name, key, message, at: before?.at ?? t })
        }
        const same = before?.kind === 'held' && sameMessage(before.message, message)
        if (quiet === 'hold' ? !same : before !== undefined) await this.#outbox.save(now)
        return quiet === 'hold'
          ? this.#logged(def, 'snoozed', 'held for quiet hours')
          : this.#logged(def, 'off', 'dropped in quiet hours')
      }
    }
    if (delivery.perHour !== null && this.#outbox.sentInHour(t) >= delivery.perHour) {
      const waited = this.#outbox.take(def.name, key) !== undefined
      if (this.#outbox.fold(def.name, key) || waited) await this.#outbox.save(now)
      return this.#logged(def, 'cooldown', 'folded into the summary')
    }

    await this.#store.prune(now)
    const previous = await this.#store.find(def.name, key)
    const id = await this.#store.open(def.name, key, now)
    try {
      await this.#send(chat, id, message)
    } catch (err) {
      if (mayHaveLanded(err)) {
        // It may be in the chat already: kept as sent, so nothing sends it twice.
        this.#log.warn(
          { alert: def.name, ...sendFailure(err) },
          'an alert may have been sent; kept as sent',
        )
        await this.#sent(delivery, now, def.name, key)
        return this.#logged(def, 'sent')
      }
      await this.#store.restore(id, previous)
      this.#outbox.take(def.name, key)
      if (err instanceof TelegramNotConfigured) {
        await this.#outbox.save(now)
        return this.#logged(def, 'no-telegram')
      }
      // Surely not in the chat: one more try later, unless it would come too late. A message
      // in parts isn't, since an earlier part may have gone.
      const asked = opts.retry || !oneSend(message) ? null : surelyNotLanded(err)
      const due = asked === null ? null : t + Math.max(ALERT_RETRY_MS, asked)
      const expires = opts.since + delivery.expiryMinutes * 60_000
      const retry = due !== null && due <= expires
      if (retry) {
        this.#outbox.put({
          kind: 'retry',
          name: def.name,
          key,
          message,
          at: opts.since,
          due,
          expires,
        })
      }
      await this.#outbox.save(now)
      this.#log.warn(
        {
          err,
          alert: def.name,
          code: err instanceof TelegramError ? err.code : undefined,
          retry: retry ? 'once' : opts.retry ? 'was the retry' : due === null ? 'final' : 'expired',
        },
        'an alert could not be sent',
      )
      return this.#logged(def, 'failed')
    }
    await this.#sent(delivery, now, def.name, key)
    return this.#logged(def, 'sent')
  }

  /** An alert went (or may have): nothing waits for its key, and it counts toward the hour. */
  async #sent(delivery: Delivery, now: Date, name: string, key: string): Promise<void> {
    const waited = this.#outbox.take(name, key) !== undefined
    if (delivery.perHour !== null) this.#outbox.noteSent(now.getTime())
    if (waited || delivery.perHour !== null) await this.#outbox.save(now)
  }

  /**
   * Sends what waits (the `core.alerts` job, every 10 seconds): held alerts once quiet hours are
   * over, retries that are due (or drops them once expired), then the summary of what went over
   * the ceiling, once the hour allows. Each send is its own turn in the queue, so a press never
   * waits behind a long list.
   */
  async tick(): Promise<void> {
    await this.#outbox.load()
    if (this.#outbox.idle()) return
    const now = this.#now()
    const { quietHours } = await this.#delivery.get()
    const quiet = inQuietHours(quietHours, now, this.#timeZone())
    for (const w of this.#outbox.list()) {
      if (w.kind === 'held' ? quiet : w.due > now.getTime()) continue
      await this.#serial(() => this.#release(w))
    }
    await this.#serial(() => this.#summarize())
  }

  async #release(w: Waiting): Promise<void> {
    // A raise or a resolve since the tick began may have replaced or removed it.
    if (this.#outbox.get(w.name, w.key) !== w) return
    const now = this.#now()
    const def = this.#defs.get(w.name)
    const expired = w.kind === 'retry' && now.getTime() > w.expires
    const status = def === undefined || expired ? null : await this.#decide(def, w.key)
    const chat = def === undefined || expired || status !== null ? null : await this.#chat()
    if (def === undefined || chat === null) {
      this.#outbox.take(w.name, w.key)
      await this.#outbox.save(now)
      this.#log.info(
        {
          alert: w.name,
          waited: w.kind,
          why: def === undefined ? 'unknown' : expired ? 'expired' : (status ?? 'no-telegram'),
        },
        'a waiting alert was dropped',
      )
      return
    }
    // A held alert's expiry counts from the end of quiet hours; a retry is the last try.
    await this.#deliver(
      def,
      w.key,
      w.message,
      chat,
      w.kind === 'held' ? { since: now.getTime(), retry: false } : { since: w.at, retry: true },
    )
  }

  /** One silent message for what went over the ceiling: counts by portal and alert, no text. */
  async #summarize(): Promise<void> {
    if (this.#outbox.folded.size === 0) return
    const now = this.#now()
    const t = now.getTime()
    const delivery = await this.#delivery.get()
    if (t < this.#summaryNotBefore) return
    if (delivery.perHour !== null && this.#outbox.sentInHour(t) >= delivery.perHour) return
    const chat = await this.#chat()
    if (chat === null) return
    const count = this.#outbox.counts().folded
    let went = true
    try {
      await sendReply(
        this.#client,
        chat,
        { text: this.#summary(delivery.perHour) },
        { retry: false, silent: true },
      )
      this.#log.info({ count }, 'alert summary sent')
    } catch (err) {
      const asked = surelyNotLanded(err)
      this.#log.warn({ ...sendFailure(err), count }, 'the alert summary could not be sent')
      if (asked !== null) {
        // Surely not in the chat: kept for a later tick.
        this.#summaryNotBefore = t + Math.max(ALERT_RETRY_MS, asked)
        return
      }
      // It may have gone, or never will (a refusal): either way it isn't sent again.
      went = mayHaveLanded(err)
    }
    this.#outbox.folded.clear()
    if (went && delivery.perHour !== null) this.#outbox.noteSent(t)
    await this.#outbox.save(now)
  }

  #summary(perHour: number | null): string {
    const byPortal = new Map<string, string[]>()
    let total = 0
    for (const [name, keys] of this.#outbox.folded) {
      const portal = this.#portalName(ownerOf(name))
      const title = this.#defs.get(name)?.title ?? name
      byPortal.set(portal, [...(byPortal.get(portal) ?? []), `${esc(title)} ×${String(keys.size)}`])
      total += keys.size
    }
    const limit = perHour === null ? '' : ` of ${String(perHour)}`
    const head = `🔕 <b>${String(total)} more alert${total === 1 ? '' : 's'}</b> came in past the hourly limit${limit}:`
    const lines = [...byPortal].map(([portal, parts]) => `• ${esc(portal)}: ${parts.join(', ')}`)
    return [head, ...lines].join('\n')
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
  #logged(def: AlertDef, status: AlertStatus, delivery?: string): AlertStatus {
    const line = { alert: def.name, status, ...(delivery === undefined ? {} : { delivery }) }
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
    // One try each, with its time limit: #deliver decides on the one retry.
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
    // One still waiting (held, or for its retry) never goes: what it said is over.
    await this.#outbox.load()
    const waited = this.#outbox.take(def.name, key) !== undefined
    const now = this.#now()
    if (waited) await this.#outbox.save(now)
    const row = await this.#store.find(def.name, key)
    if (row === undefined || row.state === 'resolved') return waited
    await this.#store.resolve(row.id, now)
    this.#log.info({ alert: def.name }, 'alert resolved')
    const setting = await this.#settings.get(def)
    const chat = message === undefined || !setting.on ? null : await this.#chat()
    if (message === undefined || chat === null) return true
    const delivery = await this.#delivery.get()
    if (setting.quiet !== 'send' && inQuietHours(delivery.quietHours, now, this.#timeZone())) {
      // The owner saw the alert; by the end of quiet hours its end is old news.
      this.#log.debug({ alert: def.name }, "a resolved alert's line was dropped in quiet hours")
      return true
    }
    const sent = await sendReply(
      this.#client,
      chat,
      { text: md2html(message.text) },
      { retry: false },
    )
      .then(() => true)
      .catch((err: unknown) => {
        this.#log.warn({ err, alert: def.name }, 'a resolved alert could not be sent')
        return mayHaveLanded(err)
      })
    // Counted toward the hour, never held back by it: one at most for each alert that went.
    if (sent && delivery.perHour !== null) {
      this.#outbox.noteSent(now.getTime())
      await this.#outbox.save(now)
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
    await this.#outbox.load()
    return {
      telegram: { on: telegram.mode === 'on', chatSet: telegram.chatId !== null },
      delivery: await this.#delivery.get(),
      waiting: this.#outbox.counts(),
      alerts,
    }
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
      quiet: setting.quiet,
    }
  }

  /** PATCH /v1/alerts/<name>: switches it, changes some of its options or its quiet hours. */
  async update(name: string, patch: AlertPatch): Promise<AlertView | null> {
    const def = this.#defs.get(name)
    if (def === undefined) return null
    await this.#settings.update(def, patch, this.#now())
    this.#log.info(
      { alert: name, on: patch.on, options: Object.keys(patch.options ?? {}), quiet: patch.quiet },
      'alert settings changed',
    )
    return this.#viewOf(def, (await this.#store.active()).get(name) ?? 0)
  }

  /** PATCH /v1/alerts: quiet hours, the ceiling per hour or the expiry (#209). */
  async updateDelivery(patch: unknown): Promise<Delivery> {
    const delivery = await this.#delivery.update(patch, this.#now())
    this.#log.info(
      {
        quietHours: delivery.quietHours !== null,
        perHour: delivery.perHour,
        expiryMinutes: delivery.expiryMinutes,
      },
      'alert delivery changed',
    )
    return delivery
  }
}

/** The job that sends what waits: every 10 seconds, logged at debug. */
export function alertsJob(alerts: AlertService): ScheduledJob {
  return {
    name: 'core.alerts',
    description:
      'Sends alerts held for quiet hours once they end, retries a failed one once, and sends ' +
      'the summary of what went over the hourly limit.',
    schedule: '*/10 * * * * *',
    catchUp: false,
    timeoutMs: 5 * 60_000,
    quiet: true,
    run: () => alerts.tick(),
  }
}

/** The same text, buttons and sound: the photo is left out, as the outbox's row leaves it. */
function sameMessage(a: AlertMessage, b: AlertMessage): boolean {
  return (
    a.text === b.text &&
    a.silent === b.silent &&
    JSON.stringify(a.buttons ?? []) === JSON.stringify(b.buttons ?? [])
  )
}

/** Whether the message goes as one send, so a failure surely left nothing in the chat. */
function oneSend(message: AlertMessage): boolean {
  return message.photo !== undefined || split(md2html(message.text)).length === 1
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
