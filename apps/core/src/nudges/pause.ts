// The pause of the lock rules (ADR-0097): one switch for the home. While it is on no lock rule
// applies: a run that starts has no lock (engine.ts `#begin`), a lock step is refused (steps.ts
// `lockRefusal`), and every open run that locks ends at once and lets its lights go. Resuming
// only clears the switch: each rule applies again from its next deadline, since a run made in the
// pause keeps its day without a lock. It changes no rule, no time and no bulb.
//
// Two doors reach it, through this one function: the owner's click in Red Light's body
// (`nudges.pause`, owner-actions.ts) and Silas on the owner's ask (`assistant.pauseLights`,
// assistant/actions.ts). The order of writes: the switch first, so a run that starts or a step
// that falls due from then on reads it; then the open runs end; then `core.lockPauseChanged`
// goes out. Logs hold the switch and a count, never a nudge's key, a room or a light.
import type { EventBus } from '../events/bus.ts'
import { freshCause } from '../events/cause.ts'
import { LOCK_PAUSE_CHANGED } from '../events/core-events.ts'
import type { Logger } from '../log.ts'
import type { NudgeSettingsStore } from './settings.ts'

/** Whether the lock rules are paused, and since when (null while they apply). */
export interface LockPause {
  paused: boolean
  since: string | null
}

/** What a change of the pause answers: how it is now, and how many held lights it let go. */
export interface LockPauseChange extends LockPause {
  /** Lock runs that held a light and ended with the pause: 0 for a resume, or with none red. */
  released: number
}

/** The pause as a door reads and sets it. */
export interface LockPauseDoor {
  get: () => Promise<LockPause>
  set: (paused: boolean) => Promise<LockPauseChange>
}

export class LockPauseSwitch implements LockPauseDoor {
  readonly #settings: Pick<NudgeSettingsStore, 'get' | 'setPaused'>
  readonly #engine: () => { pauseLocks: () => Promise<number> } | undefined
  readonly #bus: Pick<EventBus, 'publish'>
  readonly #log: Logger
  readonly #now: () => Date

  constructor(deps: {
    settings: Pick<NudgeSettingsStore, 'get' | 'setPaused'>
    /** The nudge engine, read at call time: it ends the open runs that lock. */
    engine: () => { pauseLocks: () => Promise<number> } | undefined
    bus: Pick<EventBus, 'publish'>
    log: Logger
    now?: () => Date
  }) {
    this.#settings = deps.settings
    this.#engine = deps.engine
    this.#bus = deps.bus
    this.#log = deps.log.child({ component: 'nudges' })
    this.#now = deps.now ?? (() => new Date())
  }

  async get(): Promise<LockPause> {
    const s = await this.#settings.get()
    return { paused: s.lockPaused, since: s.lockPausedSince }
  }

  /**
   * Pauses or resumes. Asked for what it already is, it changes nothing and says how it is: a
   * pause keeps the time it began, and no event goes out.
   */
  async set(paused: boolean): Promise<LockPauseChange> {
    const before = await this.#settings.get()
    if (before.lockPaused === paused) {
      return { paused, since: before.lockPausedSince, released: 0 }
    }
    const at = this.#now()
    const after = await this.#settings.setPaused(paused, at)
    // With no engine yet (core still starting) the next tick ends them: the switch is on.
    const released = paused ? ((await this.#engine()?.pauseLocks()) ?? 0) : 0
    this.#log.info(
      { paused, released },
      paused ? 'the lock rules paused' : 'the lock rules resumed',
    )
    // News for a portal that shows it (Red Light): core's own, with no owner's click behind what
    // a listener does next.
    this.#bus.publish(
      LOCK_PAUSE_CHANGED.topic,
      { paused, at: at.toISOString() },
      { retain: false, cause: freshCause('job') },
    )
    return { paused: after.lockPaused, since: after.lockPausedSince, released }
  }
}
