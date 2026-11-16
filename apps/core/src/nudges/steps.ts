// A nudge's steps (#145, ADR-0033), each dispatched once the engine has recorded it. A message
// goes through ADR-0015's alerts (the first raises, a later one sends again on the same row); a
// cue and a lock go through the plugin host to the actions the nudge settings name, as the
// `nudge` caller, which runs a write only at `may: auto`. An unlock is a release: it goes to the
// action recorded with the lock, without a caller, so no change of `may` can keep a room locked.
// A step that isn't allowed, or whose action is missing or refused, is skipped and logged by
// name. Logs hold nudge names, steps and statuses: never the text, a key or a room.
import type { AlertButton, AlertDef, AlertMessage, MasterNudge } from '@silas/sdk'
import type { AlertService } from '../alerts/service.ts'
import type { Logger } from '../log.ts'
import type { NudgeValues } from '../masters/masters.ts'
import type { PluginHost } from '../plugins/host.ts'
import type { NudgeSettings } from './settings.ts'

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
}

/** The key a nudge's lock goes by: "<nudge name>:<key>", the key being its day. */
export const lockKey = (row: StepRow): string => `${row.name}:${row.key}`

export class NudgeSteps {
  readonly #host: StepHost
  readonly #alerts: Pick<AlertService, 'forOwner' | 'again'>
  readonly #log: Logger

  constructor(deps: {
    host: StepHost
    alerts: Pick<AlertService, 'forOwner' | 'again'>
    log: Logger
  }) {
    this.#host = deps.host
    this.#alerts = deps.alerts
    this.#log = deps.log
  }

  /** The nudge's text with its buttons: `first` raises its alert, a later one sends again. */
  async message(
    row: StepRow,
    def: AlertDef | undefined,
    nudge: MasterNudge,
    step: { silent?: boolean },
    first: boolean,
  ): Promise<void> {
    if (def === undefined) return this.#skip(row, 'message', 'no alert')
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
    } catch (err) {
      this.#failed(row, 'message', err)
    }
  }

  /** A breath of light in the cue room, when the cue is on and its action may run on its own. */
  async cue(row: StepRow, strength: 'short' | 'long', s: NudgeSettings): Promise<void> {
    if (!s.cueOn) return this.#skip(row, 'cue', 'cue off')
    if (s.cueRoom === null) return this.#skip(row, 'cue', 'no room')
    if (this.#host.action(s.cueAction) === undefined) return this.#skip(row, 'cue', 'no action')
    if ((await this.#host.mayFor(s.cueAction)) !== 'auto') {
      return this.#skip(row, 'cue', 'not auto')
    }
    const out = await this.#host.call(
      s.cueAction,
      { room: s.cueRoom, strength },
      { caller: { kind: 'nudge', id: row.name } },
    )
    this.#ran(row, 'cue', out.ok ? 'ok' : out.error)
  }

  /**
   * Why a lock can't run now, or null: its switch, its room, the lock action at `may: auto`, and
   * an unlock action that exists, so no lock starts that nothing could end.
   */
  async lockRefusal(values: NudgeValues, locks: boolean, s: NudgeSettings): Promise<string | null> {
    if (!locks || !values.lock.on) return 'lock off'
    if (values.lock.room === null) return 'no room'
    if (this.#host.action(s.lockAction) === undefined) return 'no action'
    if (this.#host.action(s.unlockAction) === undefined) return 'no unlock action'
    if ((await this.#host.mayFor(s.lockAction)) !== 'auto') return 'not auto'
    return null
  }

  /** Calls the lock action; the row already says a lock is open, so every end releases it. */
  async lock(row: StepRow, room: string, s: NudgeSettings): Promise<void> {
    const out = await this.#host.call(
      s.lockAction,
      { room, key: lockKey(row), fadeMinutes: s.fadeMinutes, colour: s.colour },
      { caller: { kind: 'nudge', id: row.name } },
    )
    this.#ran(row, 'lock', out.ok ? 'ok' : out.error)
  }

  /** Releases the lock; true only when the action answered, else the job tries again. */
  async unlock(row: StepRow, action: string): Promise<boolean> {
    const out = await this.#host.call(action, { key: lockKey(row) }, { via: 'automation' })
    this.#ran(row, 'unlock', out.ok ? 'ok' : out.error)
    return out.ok
  }

  skip(row: StepRow, step: string, why: string): void {
    this.#skip(row, step, why)
  }

  #skip(row: StepRow, step: string, why: string): void {
    this.#log.info({ nudge: row.name, step, status: why }, 'nudge step skipped')
  }

  #ran(row: StepRow, step: string, status: string): void {
    const line = { nudge: row.name, step, status }
    if (status === 'ok') this.#log.info(line, 'nudge step ran')
    else this.#log.warn(line, 'nudge step refused')
  }

  #failed(row: StepRow, step: string, err: unknown): void {
    const error = err instanceof Error ? err.name : typeof err
    this.#log.warn({ nudge: row.name, step, error }, 'nudge step failed')
  }
}
