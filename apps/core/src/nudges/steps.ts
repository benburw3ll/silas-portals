// A nudge's steps (#145, ADR-0033), each dispatched once the engine has recorded it. A message
// goes through ADR-0015's alerts (the first raises, a later one sends again on the same row); a
// cue, a lock and a voice (#495) go through the plugin host to the actions the nudge settings
// name, as the `nudge` caller, which runs a write only at `may: auto`. An unlock is a release: it goes to the
// action recorded with the lock, without a caller, so no change of `may` can keep a room locked;
// that action is checked again before each call (stepActionFits). A step that isn't allowed, or
// whose action is missing or refused, is skipped and logged by name. Logs hold nudge names,
// steps and statuses: never the text, a key or a room.
import { createHash } from 'node:crypto'
import type { AlertButton, AlertDef, AlertMessage, AlertStatus, MasterNudge } from '@silas/sdk'
import type { AlertService } from '../alerts/service.ts'
import type { Logger } from '../log.ts'
import type { NudgeValues } from '../masters/masters.ts'
import type { PluginHost } from '../plugins/host.ts'
import { sayActionFits, STEP_INPUTS, stepActionFits, type NudgeSettings } from './settings.ts'

/** The buttons under every nudge's message. */
export const NUDGE_BUTTONS: AlertButton[][] = [
  [
    { text: '✅ Done', id: 'done' },
    { text: '💤 Snooze', id: 'snooze' },
  ],
  [{ text: '🚫 Not today', id: 'not' }],
]

export type StepHost = Pick<PluginHost, 'call' | 'mayFor' | 'action'>

/** What a step's dispatch needs to know about its nudge. */
export interface StepRow {
  name: string
  portal: string
  key: string
  day: string
}

/**
 * The key a nudge's lock goes by: "<nudge name>:<key>", the key being its day. A run a portal or
 * an automation started (#525) has a key of its own, which may hold anything: its lock goes by a
 * hash of it instead, the same every time, so the lock and its release match, the key never
 * reaches the lights, and the lock key stays an id the lights' contract takes.
 */
export const lockKey = (row: StepRow): string =>
  row.key === row.day
    ? `${row.name}:${row.key}`
    : `${row.name}:k${createHash('sha256').update(row.key).digest('hex').slice(0, 32)}`

/** Where a lock goes: the action and room recorded on the row when it was asked for. */
export interface LockTarget {
  action: string
  room: string
}

export class NudgeSteps {
  readonly #host: StepHost
  readonly #alerts: Pick<AlertService, 'forOwner' | 'again'>
  readonly #log: Logger
  readonly #fits: (name: string, input: unknown) => boolean
  readonly #sayFits: (name: string) => boolean

  constructor(deps: {
    host: StepHost
    alerts: Pick<AlertService, 'forOwner' | 'again'>
    log: Logger
  }) {
    this.#host = deps.host
    this.#alerts = deps.alerts
    this.#log = deps.log
    this.#fits = stepActionFits(deps.host)
    this.#sayFits = sayActionFits(deps.host)
  }

  /**
   * The nudge's text with its buttons: `first` raises its alert, a later one sends again. Answers
   * the alert's status (`sent` when it went), or null when it was skipped or failed.
   */
  async message(
    row: StepRow,
    def: AlertDef | undefined,
    nudge: MasterNudge,
    step: { silent?: boolean },
    first: boolean,
  ): Promise<AlertStatus | null> {
    if (def === undefined) {
      this.skip(row, 'message', 'no alert')
      return null
    }
    const message: AlertMessage = {
      text: nudge.text,
      buttons: NUDGE_BUTTONS,
      ...(step.silent === true ? { silent: true } : {}),
    }
    try {
      const status = first
        ? await this.#alerts.forOwner(row.portal).raise(def, row.key, message)
        : await this.#alerts.again(def, row.key, message)
      this.#log.info({ nudge: row.name, step: 'message', status }, 'nudge step ran')
      return status
    } catch (err) {
      const error = err instanceof Error ? err.name : typeof err
      this.#log.warn({ nudge: row.name, step: 'message', error }, 'nudge step failed')
      return null
    }
  }

  /** A breath of light in the cue room, when the cue is on and its action may run on its own. */
  async cue(row: StepRow, strength: 'short' | 'long', s: NudgeSettings): Promise<boolean> {
    const refused = !s.cueOn
      ? 'cue off'
      : s.cueRoom === null
        ? 'no room'
        : await this.#refusal(s.cueAction, 'cueAction')
    if (refused !== null || s.cueRoom === null) {
      this.skip(row, 'cue', refused ?? 'no room')
      return false
    }
    const out = await this.#host.call(
      s.cueAction,
      { room: s.cueRoom, strength },
      { caller: { kind: 'nudge', id: row.name } },
    )
    this.#ran(row, 'cue', out.ok ? 'ok' : out.error)
    return out.ok
  }

  /**
   * Why a lock can't run now, or null: its switch, its room, the lock action fit and at
   * `may: auto`, and an unlock action that fits, so no lock starts that nothing could end.
   */
  async lockRefusal(values: NudgeValues, locks: boolean, s: NudgeSettings): Promise<string | null> {
    if (!locks || !values.lock.on) return 'lock off'
    if (values.lock.room === null) return 'no room'
    if (!this.#fits(s.unlockAction, STEP_INPUTS.unlockAction)) return 'no unlock action'
    return await this.#refusal(s.lockAction, 'lockAction')
  }

  /** Why a cue or lock action can't run as a nudge's step, or null. */
  async #refusal(name: string, step: 'cueAction' | 'lockAction'): Promise<string | null> {
    if (!this.#fits(name, STEP_INPUTS[step])) return 'no action'
    return (await this.#host.mayFor(name)) === 'auto' ? null : 'not auto'
  }

  /**
   * The voice step (#495): the say action with the saying the owner chose, as the `nudge` caller,
   * so it runs only at `may: auto`. Skipped with no saying, with no such action (or its portal
   * off), below `auto`, and on an answer that it didn't say it (the Echo's 30 seconds). Answers
   * whether it said it. Logs the step and the status: never the saying.
   */
  async voice(row: StepRow, saying: string | null, s: NudgeSettings): Promise<boolean> {
    const why =
      saying === null
        ? 'no saying'
        : !this.#sayFits(s.sayAction)
          ? 'no action'
          : (await this.#host.mayFor(s.sayAction)) !== 'auto'
            ? 'not auto'
            : null
    if (why !== null || saying === null) {
      this.skip(row, 'voice', why ?? 'no saying')
      return false
    }
    const out = await this.#host.call(
      s.sayAction,
      { sayingId: saying },
      { caller: { kind: 'nudge', id: row.name } },
    )
    if (!out.ok) {
      this.#ran(row, 'voice', out.error)
      return false
    }
    if ((out.output as { said?: unknown } | null)?.said !== true) {
      this.skip(row, 'voice', 'not said')
      return false
    }
    this.#ran(row, 'voice', 'ok')
    return true
  }

  /** Calls the lock action; the row already says a lock is open, so every end releases it. */
  async lock(row: StepRow, to: LockTarget, s: NudgeSettings): Promise<boolean> {
    const out = await this.#host.call(
      to.action,
      { room: to.room, key: lockKey(row), fadeMinutes: s.fadeMinutes, colour: s.colour },
      { caller: { kind: 'nudge', id: row.name } },
    )
    this.#ran(row, 'lock', out.ok ? 'ok' : out.error)
    return out.ok
  }

  /** Releases the lock; true only when the action answered, else the job tries again. */
  async unlock(row: StepRow, action: string): Promise<boolean> {
    if (!this.#fits(action, STEP_INPUTS.unlockAction)) {
      this.#ran(row, 'unlock', 'no action')
      return false
    }
    const out = await this.#host.call(action, { key: lockKey(row) }, { via: 'automation' })
    this.#ran(row, 'unlock', out.ok ? 'ok' : out.error)
    return out.ok
  }

  skip(row: StepRow, step: string, why: string): void {
    this.#log.info({ nudge: row.name, step, status: why }, 'nudge step skipped')
  }

  #ran(row: StepRow, step: string, status: string): void {
    const line = { nudge: row.name, step, status }
    if (status === 'ok') this.#log.info(line, 'nudge step ran')
    else this.#log.warn(line, 'nudge step refused')
  }
}
