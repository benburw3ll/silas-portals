// The Find My helper as Presence sees it (O45, ADR-0084 decision 4): one interface, so the
// server is built and tested against a fake (test/fake-helper.ts) and no test starts Python.
// The real one (./process.ts) starts the helper that ships with the app and speaks JSON lines
// with it; this file holds what both sides agree on: the requests, the answers and their shapes,
// and the only thing of a failure that may reach a log, a status or an answer: its kind.
//
// Nothing here is personal, and nothing an answer holds is ever logged: a session is an opaque
// text only the helper reads, a device's name is outside text (ADR-0059), a location is a raw
// reading (ADR-0036 decision 2).
import { z } from 'zod'
import { Latitude, Longitude, type ItemKey } from '../../contract.ts'

/**
 * The sign-in a helper request is for, in the helper's own protocol: `phone` is the one Apple
 * sign-in (ADR-0086 decision 6); `items` stays for the items until they are removed (#1409).
 */
export type AppleAccount = 'phone' | 'items'

/**
 * Why a request failed:
 * - `missing`: the helper isn't there (a dev run without SILAS_FINDMY_PYTHON);
 * - `timeout`: no answer in time; the helper was killed;
 * - `exit`: the helper ended before it answered;
 * - `bad-answer`: its answer didn't read as the shape below;
 * - `apple-refused`: Apple refused the Apple ID, the password, the code or the session;
 * - `apple-failed`: Apple answered with something else (an outage, a limit), or not at all;
 * - `unsupported`: the pinned library can't do this yet (ADR-0084 decision 10);
 * - `gone`: the half-done sign-in a code came for is no longer held: the helper started anew,
 *   it waited too long, or three codes were refused. The owner starts the sign-in again.
 */
export const HELPER_ERROR_KINDS = [
  'missing',
  'timeout',
  'exit',
  'bad-answer',
  'apple-refused',
  'apple-failed',
  'unsupported',
  'gone',
] as const
export type HelperErrorKind = (typeof HELPER_ERROR_KINDS)[number]

/** A failed request. Its message is its kind and nothing else, so it is safe anywhere. */
export class HelperError extends Error {
  readonly kind: HelperErrorKind
  constructor(kind: HelperErrorKind) {
    super(`The Find My helper failed: ${kind}`)
    this.name = 'HelperError'
    this.kind = kind
  }
}

/** The kind of anything thrown at a helper call: a HelperError's own, or `bad-answer`. */
export const helperErrorKind = (err: unknown): HelperErrorKind =>
  err instanceof HelperError ? err.kind : 'bad-answer'

/** A session as the helper returned it: opaque text, kept only as a secret. */
const Session = z.string().min(1).max(400_000)

/**
 * A name Apple gave: control characters and the ones that turn the reading direction out, cut
 * to 100. Outside text, shown and never followed.
 */
const OutsideName = z
  .string()
  .max(1_000)
  .transform((s) =>
    s
      .replaceAll(/[\p{Cc}‪-‮⁦-⁩]/gu, ' ')
      .trim()
      .slice(0, 100),
  )

/** Where something was and when: a raw reading. */
export const HelperLocation = z.object({
  lat: Latitude,
  lon: Longitude,
  accuracyM: z.number().min(0).max(1_000_000).nullable(),
  at: z.iso.datetime(),
})
export type HelperLocation = z.output<typeof HelperLocation>

export const VersionAnswer = z.object({
  /** The helper's own version. */
  helper: z.string().max(40),
  python: z.string().max(40),
  /** The pinned libraries' versions; null when one didn't import. */
  pyicloud: z.string().max(40).nullable(),
  findmy: z.string().max(40).nullable(),
  /** Which accounts the pinned libraries can sign in today (ADR-0084 decision 10). */
  canSignIn: z.object({ phone: z.boolean(), items: z.boolean() }),
})
export type VersionAnswer = z.output<typeof VersionAnswer>

export const SignInAnswer = z.discriminatedUnion('status', [
  z.object({ status: z.literal('signed_in'), session: Session }),
  z.object({
    status: z.literal('code_needed'),
    /** The half-done sign-in, to hand back with the code: opaque, held in memory only. */
    pending: Session,
    sentTo: z.enum(['device', 'sms']),
  }),
])
export type SignInAnswer = z.output<typeof SignInAnswer>

export const CodeAnswer = z.object({ session: Session })
export type CodeAnswer = z.output<typeof CodeAnswer>

/**
 * One of the account's own devices as Apple answered (ADR-0086 decision 4): never a family
 * member's. Its name and kind are outside text; its coordinates are a raw reading that goes to the
 * owner's body and nowhere else.
 */
export const HelperDevice = z.object({
  id: z.string().min(1).max(200),
  name: OutsideName,
  /** Apple's word for the model (its display name), or empty. */
  kind: OutsideName,
  battery: z.int().min(0).max(100).nullable(),
  charging: z.boolean().nullable(),
  /** When Apple last located it; null with no location. */
  locatedAt: z.iso.datetime().nullable(),
  lat: Latitude.nullable(),
  lon: Longitude.nullable(),
  canSound: z.boolean(),
})
export type HelperDevice = z.output<typeof HelperDevice>

export const DevicesAnswer = z.object({
  /** The session's new state: saved the moment it returns. */
  session: Session,
  devices: z.array(HelperDevice).max(200),
})
export type DevicesAnswer = z.output<typeof DevicesAnswer>

/** What `playSound` and `touch` answer: the session's new state, nothing of a device. */
export const SessionAnswer = z.object({ session: Session })
export type SessionAnswer = z.output<typeof SessionAnswer>

export const HelperItemReport = z.object({
  /** The item's id, as the request named it. */
  id: z.string().min(1).max(64),
  /** Its newest report; null when the network has none for it. */
  report: HelperLocation.nullable(),
  /** Where its key index stands now, when the helper learned it: saved with its key. */
  aligned: z
    .object({ at: z.iso.datetime(), index: z.int().min(0).max(10_000_000) })
    .nullable()
    .default(null),
})
export type HelperItemReport = z.output<typeof HelperItemReport>

export const ItemReportsAnswer = z.object({
  session: Session,
  reports: z.array(HelperItemReport).max(64),
})
export type ItemReportsAnswer = z.output<typeof ItemReportsAnswer>

/** One item to ask the network about: its id here and its key material. */
export interface HelperItem {
  id: string
  key: ItemKey
}

/**
 * The helper's requests. Each one rejects with a HelperError and nothing else. A request that
 * holds a session answers the session's new state, which the caller saves with
 * `ctx.secrets.rotate` before it does anything else.
 */
export interface FindMyHelper {
  /** What the helper is made of. Never touches the network. */
  version(signal?: AbortSignal): Promise<VersionAnswer>
  /** The first step: the Apple ID and password, used for this call and never kept. */
  signIn(
    input: { account: AppleAccount; appleId: string; password: string },
    signal?: AbortSignal,
  ): Promise<SignInAnswer>
  /**
   * The second step: the code Apple sent, with the first step's `pending`. A refused code
   * (`apple-refused`) leaves the pending held for another try, three in all; after that, and for
   * a pending the helper no longer holds, the answer is `gone`.
   */
  submitCode(
    input: { account: AppleAccount; pending: string; code: string },
    signal?: AbortSignal,
  ): Promise<CodeAnswer>
  /**
   * Every device of the signed-in account's own (never a family member's), each with its name,
   * kind, battery and last location, after asking Apple to locate them once (ADR-0086 decision 4).
   */
  devices(input: { session: string }, signal?: AbortSignal): Promise<DevicesAnswer>
  /**
   * Apple's Find My sound on one of the account's own devices. An id that isn't one of them is
   * refused (`bad-answer`) before Apple is asked to play anything.
   */
  playSound(
    input: { session: string; deviceId: string },
    signal?: AbortSignal,
  ): Promise<SessionAnswer>
  /** Restores the session and answers it refreshed; reads no device and no location. */
  touch(input: { session: string }, signal?: AbortSignal): Promise<SessionAnswer>
  /** Each item's newest report from the Find My network, asked with the items account. */
  itemReports(
    input: { session: string; items: readonly HelperItem[] },
    signal?: AbortSignal,
  ): Promise<ItemReportsAnswer>
  /** Stops the helper if it runs: on a pause and when core stops. Safe to call twice. */
  stop(): Promise<void>
}

/** The helper that isn't there: every request fails as `missing`. */
export function missingHelper(): FindMyHelper {
  const missing = () => Promise.reject(new HelperError('missing'))
  return {
    version: missing,
    signIn: missing,
    submitCode: missing,
    devices: missing,
    playSound: missing,
    touch: missing,
    itemReports: missing,
    stop: () => Promise.resolve(),
  }
}
