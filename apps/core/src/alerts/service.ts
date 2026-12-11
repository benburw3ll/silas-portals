// Alerts (ADR-0015): plugins (and core) declare them, raise and resolve them by key, and core
// sends them over its own Telegram bot with buttons that come back as "wa:<row id>:<button>".
// Core keeps one alert open per name and key, holds repeats back after a button press (snooze,
// mute until resolved) or within an alert's cooldown, and keeps each alert's switch and options.
// One the owner removed from the hub's Alerts page (#937) counts as off until it's restored.
// Logs carry alert names, statuses and timings, never a message's text or a key.
//
// Delivery (#209), once an alert should go: it goes at any hour (ADR-0066). Past the ceiling per
// hour, every alert is folded into one silent summary; none is exempt. An alert held for quiet
// hours by a build before ADR-0066 is still in the outbox when the new one starts: the first tick
// sends the newest RELEASE_MAX one by one and folds the rest, and nothing holds one now. A send
// that surely did not land (ADR-0024) is tried once more after ALERT_RETRY_MS, unless the alert
// has expired by then; one that may have landed counts as sent and is never resent. Until the
// door answers again (#1192), another raise of that key sends nothing: its queued retry takes the
// new text instead, so one retry stays one, and the failure's stack is logged once per key until
// a send lands. With no ceiling set, every alert goes as it comes. The `core.alerts` job
// ticks every 10 seconds to send what waits. A portal's alert, its resolve
// line, the answer to one of its buttons or the summary that counts as sent joins the owner's
// conversation as a note (#208); one folded or dropped makes none, and neither do core's own
// alerts (core.back).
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
import type { SentNote } from '../assistant/notes.ts'
import { NEUTRAL_LINE, NEUTRAL_NUDGE, type Consent } from '../consent/consent.ts'
import type { Db } from '../db/client.ts'
import type { EventBus } from '../events/bus.ts'
import { freshCause } from '../events/cause.ts'
import { ALERT_ANSWERED } from '../events/core-events.ts'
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
  deliverReply,
  esc,
  md2html,
  plain,
  sendReply,
  split,
  type Landed,
} from '../telegram/format.ts'
import { mayHaveLanded, sendFailure, surelyNotLanded, trySend } from '../telegram/send.ts'
import type { TelegramStore } from '../telegram/store.ts'
import { AlertDelivery, type Delivery } from './delivery.ts'
import { Outbox, type Folded, type Waiting } from './outbox.ts'
import { AlertSettings, type AlertPatch, type AlertSetting } from './settings.ts'
import { AlertStore } from './store.ts'

/** How long after a send that surely did not land its one retry goes, at the soonest. */
export const ALERT_RETRY_MS = 30_000

/**
 * Of the alerts a build before ADR-0066 held for quiet hours, at most this many go one by one on
 * the first tick (the newest); the rest are folded into one silent summary, with or without a
 * ceiling.
 */
export const RELEASE_MAX = 3

/** The longest snooze a button may ask for: a week. */
const MAX_SNOOZE_MINUTES = 7 * 24 * 60

const PRESS = /^wa:(\d{1,15}):([a-z][a-z0-9_-]{0,23})$/

const MAX_KEY_CHARS = 200

/** Keys whose failure's stack is in the log, kept at most this many (the oldest go first). */
const STACKS_KEPT = 256

const utf8 = new TextEncoder()

/**
 * A key whose send surely did not land (#1192). Until the door answers after `at` (and not
 * before `notBefore`, the wait Telegram asked for) or `until` passes, a raise of it sends nothing.
 * In memory only: after a restart the next raise sends afresh.
 */
interface Failing {
  at: number
  notBefore: number
  until: number
}

const keyOf = (name: string, key: string) => `${name}\u0000${key}`

/** What core and plugin code need of the plugin host, without importing it (no cycle). */
export interface AlertHost {
  context(
    pluginId: string,
    signal: AbortSignal,
    call?: undefined,
    cause?: undefined,
    site?: string,
  ): PluginContext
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
  /** Taken off the hub's Alerts page (#937): it never sends, whatever `on` says. */
  removed: boolean
}

export interface AlertsView {
  /** Whether core's Telegram bot is on, with a chat to send to. */
  telegram: { on: boolean; chatSet: boolean }
  /** The ceiling per hour and the retry's expiry (#209). */
  delivery: Delivery
  /** Alerts waiting for their retry or folded into the next summary; `held` only from before ADR-0066. */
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
  readonly #portalName: (id: string) => string
  readonly #closeOnSend: ReadonlySet<string>
  /**
   * Every alert closed as soon as it goes: core's `closeOnSend` and a portal's own that its
   * definition marks so (#1191). Only core's make no note.
   */
  readonly #closing: ReadonlySet<string>
  readonly #off: (id: string) => PluginDef | undefined
  readonly #noteSent: ((chat: number, note: SentNote) => Promise<void>) | null
  readonly #bus: Pick<EventBus, 'publish'> | null
  readonly #hidden: ReadonlySet<string>
  readonly #doorAnswered: () => number | null
  readonly #consent: Pick<Consent, 'forPortal'> | undefined
  /** Keys whose send surely did not land, by name and key (#1192). */
  readonly #failing = new Map<string, Failing>()
  /** Keys whose failure's stack is logged already, until a send lands (#1192). */
  readonly #stacked = new Set<string>()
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
    /** A portal's name for the summary; its id by default. */
    portalName?: (id: string) => string
    /**
     * Alerts nothing answers (core.back): resolved as soon as they go, even after a hold or a
     * retry, so the next raise sends afresh and the hub shows none active.
     */
    closeOnSend?: readonly string[]
    /** The portal with this id when it's switched off in this home (#201); none by default. */
    off?: (id: string) => PluginDef | undefined
    /** Keeps a note of what was sent in the owner's conversation (#208); none by default. */
    noteSent?: (chat: number, note: SentNote) => Promise<void>
    /** Where `core.alertAnswered` is published after a press is answered (#109); none if unset. */
    bus?: Pick<EventBus, 'publish'>
    /**
     * Nudges' messages (#145, ADR-0033): kept off the Alerts card and its switches, since their
     * switch is the nudge's own; core's nudge engine is the only one that raises them.
     */
    hidden?: readonly string[]
    /**
     * When the door last answered (the Telegram poller's last good poll, epoch ms), or null when
     * unknown (#1192). A key whose send surely did not land goes on its next raise once the door
     * has answered since; with none, only another send landing or the retry's expiry frees it.
     */
    doorAnswered?: () => number | null
    /**
     * The owner's consent by class (#112): a portal with a class kept off Telegram sends its
     * alerts and nudges as one neutral line, with no photo and no button, and no resolve line.
     * Without it every alert goes as written, as before #112.
     */
    consent?: Pick<Consent, 'forPortal'>
  }) {
    this.#consent = deps.consent
    this.#bus = deps.bus ?? null
    this.#doorAnswered = deps.doorAnswered ?? (() => null)
    this.#hidden = new Set(deps.hidden ?? [])
    this.#off = deps.off ?? (() => undefined)
    this.#noteSent = deps.noteSent ?? null
    this.#portalName = deps.portalName ?? ((id) => id)
    this.#closeOnSend = new Set(deps.closeOnSend ?? [])
    for (const def of deps.defs) {
      const owner = ownerOf(def.name)
      if (owner !== 'core' && !PLUGIN_ID.test(owner)) {
        throw new Error(`Alert "${def.name}" must belong to a plugin or to core.`)
      }
      if (this.#defs.has(def.name)) throw new Error(`Alert "${def.name}" is defined twice.`)
      this.#defs.set(def.name, def)
    }
    const asked = [...this.#defs.values()].filter((d) => d.closeOnSend === true)
    this.#closing = new Set([...this.#closeOnSend, ...asked.map((d) => d.name)])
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
    // What goes is what consent lets go (#112): kept as such in the outbox and the note too.
    const outward = this.#outward(def, message)
    if (await this.#waitsForDoor(def, key, outward)) {
      return this.#logged(def, 'failed', 'waiting for the door')
    }
    return this.#deliver(def, key, outward, chat, { since: this.#now().getTime() })
  }

  /**
   * Whether the owner keeps a class of this alert's portal off Telegram (#112); core's own alerts
   * carry no portal's data. Logs the class and the alert's name, never its text.
   */
  #keptOff(def: AlertDef, what = 'an alert went as a neutral line'): boolean {
    const portal = ownerOf(def.name)
    if (portal === 'core' || this.#consent === undefined) return false
    const refusal = this.#consent.forPortal(portal, ['telegram'])
    if (refusal === null) return false
    this.#log.info(
      { class: refusal.class, destination: refusal.to, alert: def.name },
      `${what}: the owner keeps its class off Telegram`,
    )
    return true
  }

  /**
   * The message as Telegram may get it (#112): itself, or for a portal whose class the owner
   * keeps off Telegram one neutral line with no photo and no button (a nudge's says a check-in
   * is due).
   */
  #outward(def: AlertDef, message: AlertMessage): AlertMessage {
    if (!this.#keptOff(def)) return message
    return { text: this.#neutral(def), ...(message.silent === true ? { silent: true } : {}) }
  }

  /** The neutral line in an alert's place: a nudge's says a check-in is due. */
  #neutral(def: AlertDef): string {
    return this.#hidden.has(def.name) ? NEUTRAL_NUDGE : NEUTRAL_LINE
  }

  /**
   * Whether the key's last send surely did not land and the door hasn't answered since (#1192).
   * Then this raise sends nothing: its queued retry, if any, takes the new text (keeping its
   * photo when the new message has none), so a raise on every poll never adds a send.
   */
  async #waitsForDoor(def: AlertDef, key: string, message: AlertMessage): Promise<boolean> {
    const id = keyOf(def.name, key)
    const failing = this.#failing.get(id)
    if (failing === undefined) return false
    const t = this.#now().getTime()
    const answered = this.#doorAnswered()
    if (
      t > failing.until ||
      (t >= failing.notBefore && answered !== null && answered > failing.at)
    ) {
      this.#failing.delete(id)
      return false
    }
    const waiting = this.#outbox.get(def.name, key)
    if (waiting?.kind === 'retry') {
      const photo = message.photo ?? waiting.message.photo
      const next: AlertMessage = { ...message, ...(photo === undefined ? {} : { photo }) }
      this.#outbox.put({ ...waiting, message: next })
      if (!sameMessage(waiting.message, next)) await this.#outbox.save(this.#now())
    }
    return true
  }

  /** A send landed, so the door works: every key waiting for it may go again (#1192). */
  #landed(): void {
    this.#failing.clear()
    this.#stacked.clear()
  }

  /**
   * A nudge's repeat step (#145): sends the message again for a key whose alert is still open or
   * answered, its buttons on the same row, so a press still reaches the nudge. With no such row
   * (the first message never went) it raises afresh. The nudge engine records the step before it
   * calls this, so a restart never sends it twice.
   */
  again(alert: AlertDef, key: string, message: AlertMessage): Promise<AlertStatus> {
    return this.#serial(async () => {
      const def = this.#defs.get(alert.name)
      if (def !== alert || !this.#hidden.has(def.name)) {
        throw new AlertMisuse(`"${alert.name}" isn't a nudge's message.`)
      }
      const row = await this.#store.find(def.name, key)
      if (row === undefined || row.state === 'resolved') return this.#raise(def, key, message)
      const chat = await this.#chat()
      if (chat === null) return this.#logged(def, 'no-telegram')
      await this.#outbox.load()
      const now = this.#now()
      const delivery = await this.#delivery.get()
      // The ceiling holds for a repeat as for every alert (ADR-0066): past it, it is folded.
      if (delivery.perHour !== null && this.#outbox.sentInHour(now.getTime()) >= delivery.perHour) {
        if (this.#outbox.fold(def.name, key)) await this.#outbox.save(now)
        return this.#logged(def, 'cooldown', 'folded into the summary')
      }
      // A repeat keeps to consent as the first did (#112).
      const outward = this.#outward(def, message)
      try {
        await this.#send(chat, row.id, outward)
        this.#landed()
      } catch (err) {
        if (!mayHaveLanded(err)) {
          this.#log.warn({ alert: def.name, ...sendFailure(err) }, 'a nudge repeat was not sent')
          return this.#logged(def, 'failed')
        }
      }
      // It went, or may have: it counts toward the hour, as the first message did.
      if (delivery.perHour !== null) {
        this.#outbox.noteSent(now.getTime())
        await this.#outbox.save(now)
      }
      await this.#notedAlert(chat, def, 'alert', outward)
      return this.#logged(def, 'sent')
    })
  }

  /** Core's chat, while its Telegram is on; else null. */
  async #chat(): Promise<number | null> {
    const telegram = await this.#telegram.get()
    return telegram.mode === 'on' && telegram.chatId !== null ? telegram.chatId : null
  }

  /**
   * An alert that should go, at any hour: folded past the ceiling, or sent. `since` is when it
   * was raised (or released from the outbox), which its expiry counts from. With `last` (the
   * retry's expiry), this is its one retry: a failure is final.
   */
  async #deliver(
    def: AlertDef,
    key: string,
    message: AlertMessage,
    chat: number,
    opts: { since: number; last?: number },
  ): Promise<AlertStatus> {
    const now = this.#now()
    const t = now.getTime()
    const delivery = await this.#delivery.get()
    // The ceiling holds for every alert (ADR-0066): none breaks it.
    if (delivery.perHour !== null && this.#outbox.sentInHour(t) >= delivery.perHour) {
      if (this.#outbox.fold(def.name, key)) await this.#outbox.save(now)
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
        await this.#sent(delivery, now, def.name, key, id)
        await this.#notedAlert(chat, def, 'alert', message)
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
      const last = opts.last !== undefined
      const notLanded = surelyNotLanded(err)
      const asked = last || !oneSend(message) ? null : notLanded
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
      // Until the door answers again, raises of this key wait for that one retry (#1192).
      if (notLanded !== null) {
        this.#fails(def.name, key, { at: t, notBefore: t + notLanded, until: opts.last ?? expires })
      }
      await this.#outbox.save(now)
      const first = !this.#stacked.has(keyOf(def.name, key))
      if (first) this.#stack(keyOf(def.name, key))
      this.#log.warn(
        {
          // The stack once per key until a send lands: a raise every poll logs one line each.
          ...(first ? { err } : { error: err instanceof Error ? err.name : typeof err }),
          alert: def.name,
          code: err instanceof TelegramError ? err.code : undefined,
          retry: retry ? 'once' : last ? 'was the retry' : due === null ? 'final' : 'expired',
        },
        'an alert could not be sent',
      )
      return this.#logged(def, 'failed')
    }
    this.#landed()
    await this.#sent(delivery, now, def.name, key, id)
    await this.#notedAlert(chat, def, 'alert', message)
    return this.#logged(def, 'sent')
  }

  /** Notes a key whose send surely did not land, dropping notes whose time is up (#1192). */
  #fails(name: string, key: string, failing: Failing): void {
    for (const [id, f] of this.#failing) if (failing.at > f.until) this.#failing.delete(id)
    this.#failing.set(keyOf(name, key), failing)
  }

  /** Notes that a key's failure is in the log with its stack, keeping the newest few. */
  #stack(id: string): void {
    this.#stacked.add(id)
    for (const old of this.#stacked) {
      if (this.#stacked.size <= STACKS_KEPT) break
      this.#stacked.delete(old)
    }
  }

  /** What went joins the owner's conversation (#208). Never throws, nor logs the words. */
  async #noted(chat: number, note: SentNote): Promise<void> {
    try {
      await this.#noteSent?.(chat, note)
    } catch (err) {
      const error = err instanceof Error ? err.name : typeof err
      this.#log.warn({ kind: note.kind, portal: note.portal, error }, 'could not note an alert')
    }
  }

  /**
   * A portal's alert, its end, or the answer to one of its buttons, as a note. Core's own
   * (core.back) and those nothing answers make none: news about the hub, not something a
   * follow-up refers to.
   */
  async #notedAlert(
    chat: number,
    def: AlertDef,
    kind: 'alert' | 'alert-end' | 'alert-answer',
    message: Pick<AlertMessage, 'text' | 'buttons' | 'photo'>,
    button?: string,
  ): Promise<void> {
    const portal = ownerOf(def.name)
    if (portal === 'core' || this.#closeOnSend.has(def.name)) return
    // The next turn's model reads the note (#208): it keeps to the AI's cell too (#112).
    const kept = this.#keptFromAi(def)
    await this.#noted(chat, {
      kind,
      portal,
      about: def.title,
      ...(button === undefined || kept ? {} : { button }),
      text: kept ? this.#neutral(def) : message.text,
      buttons: kept ? [] : (message.buttons ?? []).flat().map((b) => b.text),
      photo: !kept && message.photo !== undefined,
    })
  }

  /**
   * Whether the owner keeps a class of this alert's portal from the AI (#112): its note then
   * holds the neutral line alone. Logs the class and the alert's name, never its text.
   */
  #keptFromAi(def: AlertDef): boolean {
    const portal = ownerOf(def.name)
    if (portal === 'core' || this.#consent === undefined) return false
    const refusal = this.#consent.forPortal(portal, ['ai'])
    if (refusal === null) return false
    this.#log.info(
      { class: refusal.class, destination: refusal.to, alert: def.name },
      "an alert's note went as a neutral line: the owner keeps its class from the AI",
    )
    return true
  }

  /**
   * An alert went (or may have): nothing waits for its key, it leaves the summary, it counts
   * toward the hour, and one nothing answers is closed at once.
   */
  async #sent(
    delivery: Delivery,
    now: Date,
    name: string,
    key: string,
    row: number,
  ): Promise<void> {
    this.#failing.delete(keyOf(name, key))
    const waited = this.#outbox.take(name, key) !== undefined
    const unfolded = this.#outbox.unfold(name, key)
    if (delivery.perHour !== null) this.#outbox.noteSent(now.getTime())
    if (waited || unfolded || delivery.perHour !== null) await this.#outbox.save(now)
    if (this.#closing.has(name)) await this.#store.resolve(row, now)
  }

  /**
   * A resolve's line, as a plain message; it counts toward the hour, never held back by it. None
   * for a portal whose class the owner keeps off Telegram (#112): its alert said nothing to end.
   */
  async #sendNote(
    def: AlertDef,
    chat: number,
    text: string,
    opts: { silent: boolean },
  ): Promise<void> {
    if (this.#keptOff(def, 'a resolve line was kept back')) return
    const now = this.#now()
    const sent = await sendReply(
      this.#client,
      chat,
      { text: md2html(text) },
      { retry: false, silent: opts.silent },
    )
      .then(() => {
        this.#landed()
        return true
      })
      .catch((err: unknown) => {
        this.#log.warn({ err, alert: def.name }, 'a resolved alert could not be sent')
        return mayHaveLanded(err)
      })
    if (sent && (await this.#delivery.get()).perHour !== null) {
      this.#outbox.noteSent(now.getTime())
      await this.#outbox.save(now)
    }
    if (sent) await this.#notedAlert(chat, def, 'alert-end', { text })
  }

  /**
   * Sends what waits (the `core.alerts` job, every 10 seconds): the newest RELEASE_MAX alerts
   * held by a build before ADR-0066, with the rest folded; retries that are due (or drops them
   * once expired); then the summary once the hour allows. Each send is its own turn in the queue,
   * so a press never waits behind a long list.
   */
  async tick(): Promise<void> {
    await this.#outbox.load()
    if (this.#outbox.idle()) return
    const now = this.#now()
    await this.#serial(() => this.#capRelease())
    for (const w of this.#outbox.list()) {
      if (w.kind !== 'held' && w.due > now.getTime()) continue
      await this.#serial(() => this.#release(w))
    }
    await this.#serial(() => this.#summarize())
  }

  /** Held alerts from before ADR-0066 past the newest few go into the summary instead. */
  async #capRelease(): Promise<void> {
    const held = this.#outbox
      .list()
      .filter((w) => w.kind === 'held' && w.note !== true)
      .reverse()
    const past = held.slice(RELEASE_MAX)
    for (const w of past) this.#outbox.fold(w.name, w.key)
    if (past.length === 0) return
    await this.#outbox.save(this.#now())
    this.#log.info({ folded: past.length }, 'held alerts past the newest few went into the summary')
  }

  async #release(w: Waiting): Promise<void> {
    // A raise or a resolve since the tick began may have replaced or removed it.
    if (this.#outbox.get(w.name, w.key) !== w) return
    const now = this.#now()
    const def = this.#defs.get(w.name)
    const note = w.kind === 'held' && w.note === true
    const expired = w.expires !== undefined && now.getTime() > w.expires
    let why: string | null = def === undefined ? 'unknown' : expired ? 'expired' : null
    if (def !== undefined && why === null) {
      why = note
        ? switchedOn(await this.#settings.get(def))
          ? null
          : 'off'
        : await this.#decide(def, w.key)
    }
    const chat = why === null ? await this.#chat() : null
    if (def === undefined || chat === null || note) {
      this.#outbox.take(w.name, w.key)
      await this.#outbox.save(now)
    }
    if (def === undefined || chat === null) {
      this.#log.info(
        { alert: w.name, waited: w.kind, why: why ?? 'no-telegram' },
        'a waiting alert was dropped',
      )
      return
    }
    // A held resolve line goes quietly: news, not a call to act.
    if (note) return this.#sendNote(def, chat, w.message.text, { silent: true })
    // A held alert's expiry counts from its release; a retry, or an alert held when its retry
    // came due, gets its last try. It keeps to consent as it stands now (#112), as a raise does.
    await this.#deliver(
      def,
      w.key,
      this.#outward(def, w.message),
      chat,
      w.expires === undefined ? { since: now.getTime() } : { since: w.at, last: w.expires },
    )
  }

  /**
   * One silent message for what was folded (past the ceiling, or held before ADR-0066 past the
   * newest of its alert): counts by portal and alert, no text. Marked sent before it goes, so a
   * crash in between loses it rather than sends it twice (ADR-0024); put back only when it
   * surely didn't land.
   */
  async #summarize(): Promise<void> {
    if (!this.#outbox.hasFolded()) return
    const now = this.#now()
    const t = now.getTime()
    const delivery = await this.#delivery.get()
    if (t < this.#summaryNotBefore) return
    if (delivery.perHour !== null && this.#outbox.sentInHour(t) >= delivery.perHour) return
    const chat = await this.#chat()
    if (chat === null) return
    const folded = this.#outbox.takeFolded()
    // One switched off or removed (#937) since it was folded is left out: it never sends.
    for (const name of [...folded.keys()]) {
      const def = this.#defs.get(name)
      if (def === undefined || !switchedOn(await this.#settings.get(def))) folded.delete(name)
    }
    if (folded.size === 0) {
      await this.#outbox.save(now)
      return
    }
    const count = [...folded.values()].reduce((n, keys) => n + keys.size, 0)
    await this.#outbox.save(now)
    const summary = this.#summary(folded)
    let went: boolean
    try {
      await sendReply(this.#client, chat, { text: summary }, { retry: false, silent: true })
      this.#landed()
      this.#log.info({ count }, 'alert summary sent')
      went = true
    } catch (err) {
      const asked = surelyNotLanded(err)
      this.#log.warn({ ...sendFailure(err), count }, 'the alert summary could not be sent')
      if (asked !== null) {
        // Surely not in the chat: put back for a later tick.
        this.#outbox.refold(folded)
        await this.#outbox.save(now)
        this.#summaryNotBefore = t + Math.max(ALERT_RETRY_MS, asked)
        return
      }
      // It may have gone, or never will (a refusal): either way it isn't sent again.
      went = mayHaveLanded(err)
    }
    if (went && delivery.perHour !== null) {
      this.#outbox.noteSent(t)
      await this.#outbox.save(now)
    }
    if (went) await this.#noted(chat, { kind: 'summary', portal: null, text: plain(summary) })
  }

  #summary(folded: Folded): string {
    const byPortal = new Map<string, string[]>()
    let total = 0
    for (const [name, keys] of folded) {
      const portal = this.#portalName(ownerOf(name))
      const title = this.#defs.get(name)?.title ?? name
      byPortal.set(portal, [...(byPortal.get(portal) ?? []), `${esc(title)} ×${String(keys.size)}`])
      total += keys.size
    }
    const head = `🔕 <b>${String(total)} more alert${total === 1 ? '' : 's'}</b> came in while the chat was kept quiet:`
    const lines = [...byPortal].map(([portal, parts]) => `• ${esc(portal)}: ${parts.join(', ')}`)
    return [head, ...lines].join('\n')
  }

  /** Why nothing should be sent now, or null to send. */
  async #decide(def: AlertDef, key: string): Promise<AlertStatus | null> {
    if (!switchedOn(await this.#settings.get(def))) return 'off'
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
    // One still waiting (held, or for its retry) never goes, and one folded leaves the summary:
    // what it said is over.
    await this.#outbox.load()
    const waited = this.#outbox.take(def.name, key) !== undefined
    const unfolded = this.#outbox.unfold(def.name, key)
    this.#failing.delete(keyOf(def.name, key))
    const now = this.#now()
    if (waited || unfolded) await this.#outbox.save(now)
    const row = await this.#store.find(def.name, key)
    if (row === undefined || row.state === 'resolved') return waited || unfolded
    await this.#store.resolve(row.id, now)
    this.#log.info({ alert: def.name }, 'alert resolved')
    const setting = await this.#settings.get(def)
    const chat = message === undefined || !switchedOn(setting) ? null : await this.#chat()
    if (message === undefined || chat === null) return true
    // Counted toward the hour, never held back by it: one at most for each alert that went.
    await this.#sendNote(def, chat, message.text, { silent: false })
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
    const m = PRESS.exec(data)
    const row = m === null ? undefined : await this.#store.byId(Number(m[1]))
    const def = row === undefined ? undefined : this.#defs.get(row.name)
    // A press on an alert sent before the owner kept its portal's class off Telegram (#112): the
    // press still counts, and whatever answers it goes as the neutral line.
    const neutral = def !== undefined && this.#keptOff(def, "an alert button's answer went neutral")
    const say = (text: string, apart = false) =>
      this.#reply(chat, message, neutral ? esc(NEUTRAL_LINE) : text, apart)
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
          def.onButton(
            { key: row.key, button },
            host.context(ownerOf(def.name), limited, undefined, undefined, `${def.name}.button`),
          ),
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
    // The answer is stored, so automations may run on it (#109): the alert's name and the
    // button only, never its key or a text. The bus only queues it and never throws.
    this.#bus?.publish(
      ALERT_ANSWERED.topic,
      { alert: def.name, button, at: now.toISOString() },
      { retain: ALERT_ANSWERED.retain, cause: freshCause('command') },
    )
    const said = neutral ? NEUTRAL_LINE : answer.text
    const landed = await this.#reply(chat, message, md2html(said))
    // The answer joins the conversation too (#257), unless it surely never reached the chat. The
    // press and its write are done by now, and #noted never throws, so a note can't undo them.
    if (landed !== 'no') {
      await this.#notedAlert(chat, def, 'alert-answer', { text: said }, button)
    }
  }

  /**
   * Puts the text in place of the pressed message (its caption for a photo), which drops its
   * buttons, as v0.1 does. With `apart`, or when there's no message to edit or the edit fails,
   * sends it as a message of its own instead. Never throws; says whether the owner got it.
   */
  async #reply(
    chat: number,
    message: TgMessage | undefined,
    html: string,
    apart = false,
  ): Promise<Landed> {
    let edit: Landed = 'no'
    if (!apart && message !== undefined) {
      const caption = message.photo !== undefined
      const body = { chat_id: chat, message_id: message.message_id, text: html }
      try {
        await this.#client.editMessage({ ...body, parse_mode: 'HTML' }, caption)
        return 'yes'
      } catch (err) {
        if (err instanceof TelegramError && /parse entities/i.test(err.message)) {
          const edited = await this.#client
            .editMessage({ ...body, text: plain(html) }, caption)
            .then(
              () => true,
              () => false,
            )
          if (edited) return 'yes'
        }
        if (mayHaveLanded(err)) edit = 'maybe'
        this.#log.warn({ err }, 'could not edit an alert; sending the answer instead')
      }
    }
    const sent = await deliverReply(this.#client, chat, { text: html }, this.#log)
    return sent === 'no' ? edit : sent
  }

  /** Every alert, for GET /v1/alerts and the command line. */
  async view(): Promise<AlertsView> {
    const telegram = await this.#telegram.get()
    const active = await this.#store.active(this.#closing)
    const alerts: AlertView[] = []
    for (const def of this.#defs.values()) {
      if (this.#hidden.has(def.name)) continue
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
      removed: setting.removed,
    }
  }

  /**
   * PATCH /v1/alerts/<name>: switches it, changes some of its options, or
   * removes or restores it (#937).
   */
  async update(name: string, patch: AlertPatch): Promise<AlertView | null> {
    const def = this.#defs.get(name)
    if (def === undefined || this.#hidden.has(name)) return null
    await this.#settings.update(def, patch, this.#now())
    this.#log.info(
      {
        alert: name,
        on: patch.on,
        options: Object.keys(patch.options ?? {}),
        removed: patch.removed,
      },
      'alert settings changed',
    )
    return this.#viewOf(def, (await this.#store.active(this.#closing)).get(name) ?? 0)
  }

  /** PATCH /v1/alerts: the ceiling per hour or the expiry (#209). */
  async updateDelivery(patch: unknown): Promise<Delivery> {
    const delivery = await this.#delivery.update(patch, this.#now())
    this.#log.info(
      {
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
      'Retries a failed alert once, sends one held by an older build, and sends the summary ' +
      'of what went over the hourly limit.',
    schedule: '*/10 * * * * *',
    catchUp: false,
    timeoutMs: 5 * 60_000,
    quiet: true,
    run: () => alerts.tick(),
  }
}

/** Whether an alert may send: switched on, and not removed from the hub's Alerts page (#937). */
function switchedOn(setting: AlertSetting): boolean {
  return setting.on && !setting.removed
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
