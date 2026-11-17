// The owner's own location over Telegram (#509, ADR-0036 decisions 6 and 7). Only a location the
// owner shared from the owner's chat, static or live and not forwarded, is handed to the presence
// portal, through its internal `presence.fix` with core's own caller: no door, portal, automation
// or Silas reaches that action. A venue or a forwarded location is not where the owner is.
//
// The coordinates go only into that call's input: never into a log line, an event, the journal,
// chat memory, the AI or a reply. When the portal took the fix, core publishes
// `core.locationShared { at }`; when it is off, paused or has no place, nothing is published, and
// the share gets today's line. A reply names no place: whether it may is #112's call.
//
// This file is allow-listed in scripts/lib/core-caller.ts: its caller stays here, never exported.
import { z } from 'zod'
import type { EventBus } from '../events/bus.ts'
import { freshCause } from '../events/cause.ts'
import { LOCATION_SHARED } from '../events/core-events.ts'
import type { Logger } from '../log.ts'
import type { PluginHost } from '../plugins/host.ts'
import type { TgMessage } from './client.ts'

export const AT_PLACE_LINE = 'At one of your places.'
export const NOT_AT_PLACE_LINE = 'Not at a place you named.'
export const FOLLOWING_LINE = 'Following your live location.'

/** The action that takes a fix: the presence portal's, internal (#509). */
const FIX = 'presence.fix'

/** Core's own caller for it. Never exported (scripts/lib/core-caller.ts). */
const CALLER = { kind: 'core', id: 'telegram' } as const

/** What the portal answers; anything else counts as not kept. */
const Answer = z.object({ kept: z.boolean(), placeId: z.string().nullable() })

/** A location the owner shared of where the owner is. */
export interface OwnLocation {
  lat: number
  lon: number
  accuracyM?: number
  /** A live share: its updates follow as edits. */
  live: boolean
  /** When it was sent, or for an edit when it moved (ISO). */
  at: string
}

/**
 * The owner's own location in a message: one that reads as a location, not a venue (a place
 * someone picked), not forwarded (someone else's), not an inline bot's result. Undefined for
 * anything else.
 */
export function ownLocationOf(m: TgMessage, now: Date): OwnLocation | undefined {
  const loc = m.location
  if (loc === undefined || loc === null) return undefined
  if (
    m.venue !== undefined ||
    m.forward_origin !== undefined ||
    m.forward_date !== undefined ||
    m.via_bot !== undefined
  ) {
    return undefined
  }
  const seconds = m.edit_date ?? m.date
  return {
    lat: loc.latitude,
    lon: loc.longitude,
    ...(loc.horizontal_accuracy === undefined ? {} : { accuracyM: loc.horizontal_accuracy }),
    live: loc.live_period !== undefined,
    at: (seconds === undefined ? now : new Date(seconds * 1000)).toISOString(),
  }
}

/** Whether the portal kept the fix, and whether it is in one of the owner's places. */
export interface Handed {
  kept: boolean
  atPlace: boolean
}

export class TelegramLocations {
  readonly #host: Pick<PluginHost, 'call'>
  readonly #bus: Pick<EventBus, 'publish'> | null
  readonly #log: Logger
  readonly #now: () => Date

  constructor(deps: {
    host: Pick<PluginHost, 'call'>
    bus: Pick<EventBus, 'publish'> | null
    log: Logger
    now?: () => Date
  }) {
    this.#host = deps.host
    this.#bus = deps.bus
    this.#log = deps.log
    this.#now = deps.now ?? (() => new Date())
  }

  /** Hands the location to the presence portal. Never throws; logs a code or a switch only. */
  async hand(loc: OwnLocation, signal: AbortSignal): Promise<Handed> {
    const no: Handed = { kept: false, atPlace: false }
    let answer: z.output<typeof Answer> | undefined
    try {
      const outcome = await this.#host.call(FIX, loc, { caller: CALLER, signal })
      if (!outcome.ok) {
        // Off, not compiled in, or refused: the code only.
        this.#log.debug({ error: outcome.error }, 'a shared location was not taken')
        return no
      }
      const parsed = Answer.safeParse(outcome.output)
      answer = parsed.data
    } catch (err) {
      this.#log.warn(
        { error: err instanceof Error ? err.name : typeof err },
        'a shared location failed',
      )
      return no
    }
    if (answer?.kept !== true) {
      // Debug: a live share sends many.
      this.#log.debug({ live: loc.live }, 'a shared location was not kept')
      return no
    }
    this.#bus?.publish(
      LOCATION_SHARED.topic,
      { at: this.#now().toISOString() },
      // A job's chain, as core's own call to the portal runs in: no owner's click is behind it.
      { retain: LOCATION_SHARED.retain, cause: freshCause('job') },
    )
    this.#log.debug({ live: loc.live }, 'a shared location taken')
    return { kept: true, atPlace: answer.placeId !== null }
  }
}

/** The one line for a share the portal kept: a single one's place, or that a live one is followed. */
export function keptLine(live: boolean, atPlace: boolean): string {
  if (live) return FOLLOWING_LINE
  return atPlace ? AT_PLACE_LINE : NOT_AT_PLACE_LINE
}
