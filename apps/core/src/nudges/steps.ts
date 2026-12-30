// A nudge's steps (#145, ADR-0033), each dispatched once the engine has recorded it. A message
// goes through ADR-0015's alerts (the first raises, a later one sends again on the same row); a
// cue, a lock and a voice (#495) go through the plugin host to the actions the nudge settings
// name, as the `nudge` caller, which runs a write only at `may: auto`. An unlock is a release: it goes to the
// action recorded with the lock, without a caller, so no change of `may` can keep a room locked;
// that action is checked again before each call (stepActionFits). A step that isn't allowed, or
// whose action is missing or refused, is skipped and logged by name. Logs hold nudge names,
// steps, statuses and counts: never the text, a key, a room or a light.
import { createHash } from 'node:crypto'
import {
  MAX_NUDGE_TEXT_CHARS,
  type AlertButton,
  type AlertDef,
  type AlertMessage,
  type AlertStatus,
} from '@silas/sdk'
import type { AlertService } from '../alerts/service.ts'
import type { Logger } from '../log.ts'
import { BACK_AFTER_DEFAULT, BackMinutes, type NudgeValues } from '../masters/masters.ts'
import type { PluginHost } from '../plugins/host.ts'
import {
  lockReadiness,
  sayActionFits,
  STEP_INPUTS,
  stepActionFits,
  type NudgeSettings,
} from './settings.ts'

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

/**
 * What a lock holds (ADR-0037 decision 7): a room, lights, or both; never neither. `backAfter`
 * (decision 9): each light's come-back minutes, from the nudge's values as they are when the lock
 * is sent.
 */
export interface LockTargets {
  room: string | null
  lights: readonly string[]
  backAfter?: Readonly<Record<string, number | null>>
}

/** The come-back minutes of `lights` from the nudge's values now (a listed light reads 5). */
export const backAfterFor = (
  values: NudgeValues,
  lights: readonly string[],
): Record<string, number | null> =>
  Object.fromEntries(
    lights.map((l) => [
      l,
      Object.hasOwn(values.lock.backAfter, l)
        ? (values.lock.backAfter[l] ?? null)
        : BACK_AFTER_DEFAULT,
    ]),
  )

/** Where a lock goes: the action, room and lights recorded on the row when it was asked for. */
export interface LockTarget extends LockTargets {
  action: string
}

/** The lights recorded on a run's row (a JSON list), read leniently: [] for none or a bad value. */
export function recordedLights(raw: string | null): string[] {
  if (raw === null) return []
  try {
    const v: unknown = JSON.parse(raw)
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

/** The sample a lock action that takes lights declares beside the room (ADR-0037 decision 7). */
const LIGHTS_SAMPLE = { ...STEP_INPUTS.lockAction, lights: ['1'] }
/** The sample a lock action that takes each light's come-back minutes declares (decision 9). */
const BACK_SAMPLE = { ...LIGHTS_SAMPLE, backAfter: { '1': 5 } }

/**
 * A message's text within MAX_NUDGE_TEXT_CHARS (#780): a longer one is cut at the last line end
 * that fits, or, with no line end, a character short with an ellipsis.
 */
export function cutNudgeText(text: string): string {
  if (text.length <= MAX_NUDGE_TEXT_CHARS) return text
  // The last line end at or before the limit: everything before it fits whole.
  const end = text.lastIndexOf('\n', MAX_NUDGE_TEXT_CHARS)
  return end > 0 ? text.slice(0, end) : text.slice(0, MAX_NUDGE_TEXT_CHARS - 1) + '…'
}

/** The target's minutes for its own lights only, each 0 to 120 or null (5 for one not given). */
function backAfterOf(to: LockTargets): Record<string, number | null> {
  const given = to.backAfter ?? {}
  return Object.fromEntries(
    to.lights.map((l) => {
      const v = Object.hasOwn(given, l) ? BackMinutes.safeParse(given[l]) : null
      return [l, v?.success === true ? v.data : BACK_AFTER_DEFAULT]
    }),
  )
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
   * The message's `text` (the nudge's declared text, or what its portal gave for this send,
   * #780) with its buttons: `first` raises its alert, a later one sends again. Answers the
   * alert's status (`sent` when it went), or null when it was skipped or failed.
   */
  async message(
    row: StepRow,
    def: AlertDef | undefined,
    text: string,
    step: { silent?: boolean },
    first: boolean,
  ): Promise<AlertStatus | null> {
    if (def === undefined) {
      this.skip(row, 'message', 'no alert')
      return null
    }
    const message: AlertMessage = {
      text: cutNudgeText(text),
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
   * Why a lock can't run now, or null: its switch, the pause of every lock rule, a target (a room
   * or lights), the lock action fit and at `may: auto`, and an unlock action that fits, so no
   * lock starts that nothing could end.
   */
  async lockRefusal(values: NudgeValues, locks: boolean, s: NudgeSettings): Promise<string | null> {
    if (!locks || !values.lock.on) return 'lock off'
    // The lock rules are paused (ADR-0097): nothing locks, a lock sent again after a restart too.
    if (s.lockPaused) return 'paused'
    if (values.lock.room === null && values.lock.lights.length === 0) return 'no target'
    if (!this.#fits(s.unlockAction, STEP_INPUTS.unlockAction)) return 'no unlock action'
    // The one answer the view, a rule's write and `nudges.allowLock` read too (#673).
    const { why } = await lockReadiness(this.#host, s)
    return why === null ? null : why === 'missing' ? 'no action' : 'not auto'
  }

  /**
   * What a lock step holds with the lock action now: the nudge's room, and its lights when the
   * action's input declares `lights` (a lock action that takes a room only gets the room, and the
   * lights left out are logged by count, never by id). Null when that leaves nothing to hold.
   */
  lockTargets(row: StepRow, values: NudgeValues, s: NudgeSettings): LockTargets | null {
    const { room, lights } = values.lock
    const takes = lights.length === 0 || this.#fits(s.lockAction, LIGHTS_SAMPLE)
    if (!takes) {
      this.#log.info(
        { nudge: row.name, step: 'lock', lights: lights.length },
        'lock action takes no lights: they are left out',
      )
    }
    const kept = takes ? [...lights] : []
    return room === null && kept.length === 0
      ? null
      : { room, lights: kept, backAfter: backAfterFor(values, kept) }
  }

  /** Why a cue action can't run as a nudge's step, or null. */
  async #refusal(name: string, step: 'cueAction'): Promise<string | null> {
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

  /**
   * Calls the lock action with the room and the lights, under one key; the row already says a lock
   * is open, so every end releases it.
   */
  async lock(row: StepRow, to: LockTarget, s: NudgeSettings): Promise<boolean> {
    // Each light's come-back minutes, only to a lock action whose input declares them (decision
    // 9); to one that doesn't, the lock goes without them and the step logs how many.
    const back = to.lights.length === 0 ? null : backAfterOf(to)
    const sendsBack = back !== null && this.#fits(to.action, BACK_SAMPLE)
    if (back !== null && !sendsBack) {
      this.#log.info(
        { nudge: row.name, step: 'lock', lights: to.lights.length },
        'lock action takes no backAfter: sent without it',
      )
    }
    const input = {
      ...(to.room === null ? {} : { room: to.room }),
      ...(to.lights.length === 0 ? {} : { lights: [...to.lights] }),
      ...(sendsBack ? { backAfter: back } : {}),
      key: lockKey(row),
      fadeMinutes: s.fadeMinutes,
      colour: s.colour,
    }
    const out = await this.#host.call(to.action, input, {
      caller: { kind: 'nudge', id: row.name },
    })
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
