// Presence's Apple sign-in (#1374, ADR-0084 decision 2, one sign-in since ADR-0086 decision 6),
// after Ring's (plugins/ring/server/sign-in.ts). The Apple ID and password go to the helper for
// one attempt and are never kept; the six-digit code Apple sends comes on a second call within 10
// minutes, three codes at most, while the half-done sign-in waits in memory. Only the session is
// kept: the secret `presence.apple-phone`, saved inside `ctx.secrets.rotate` the moment the helper
// returns it, so a call that throws saves nothing. A session Apple refuses later is deleted, and
// the sign-in reads `reauth` with the time it ended until the owner signs in again. The items'
// session (`presence.apple-items`) stays readable here for their poll until #1409 removes them; no
// action signs it in any more. A log line names the account kind and the outcome, never the Apple
// ID, the password, the code or the session.
import { ActionError, type PluginContext } from '@silas/sdk'
import type { z } from 'zod'
import {
  updated,
  type AppleState,
  type appleSignIn,
  type SignInFailure,
  type Status,
} from '../../contract.ts'
import { isPaused, saveSettings, type Settings } from '../store.ts'
import {
  HelperError,
  helperErrorKind,
  type AppleAccount,
  type FindMyHelper,
  type HelperErrorKind,
  type VersionAnswer,
} from './helper.ts'

/** Each account's session, a secret (short name): `presence.apple-phone`, `presence.apple-items`. */
export const SESSION_SECRETS = {
  phone: 'apple-phone',
  items: 'apple-items',
} as const satisfies Record<AppleAccount, string>

/** How long a sign-in waits for its code. */
export const ATTEMPT_MS = 10 * 60_000

/** Codes Apple may refuse in one sign-in, as the helper counts them: the last ends the attempt. */
export const CODE_TRIES = 3

type Input = z.output<typeof appleSignIn.input>
type Answer = z.input<typeof appleSignIn.output>

/** A sign-in call's step: the first, with the Apple ID and password, or the code alone. */
type Step = { code: string } | { appleId: string; password: string }

/** Which step a call is. The code step takes nothing but the code. */
function stepOf(input: Input): Step {
  if (input.code !== undefined) return { code: input.code }
  if (input.appleId === undefined || input.password === undefined) {
    throw new ActionError('invalid_input', 'Give the Apple ID and the password.', 400)
  }
  return { appleId: input.appleId, password: input.password }
}

/**
 * What a sign-in, a sign-out or Apple's refusal writes for an account: whether Apple refused its
 * session and, for the phone's, since when it has been held and when Apple ended it.
 */
const reauth = (account: AppleAccount, on: boolean, at: string | null): Partial<Settings> =>
  account === 'phone'
    ? {
        applePhoneReauth: on,
        appleSince: on || at === null ? null : at,
        appleEndedAt: on ? at : null,
      }
    : { appleItemsReauth: on }

/** What the owner is told when the helper failed: its kind, cut to the answer's few words. */
const failureOf = (kind: HelperErrorKind): SignInFailure =>
  kind === 'missing' ? 'no_helper' : kind === 'unsupported' ? 'unsupported' : 'no_answer'

/** Thrown inside a rotate's refresh so nothing is saved. Never leaves this file. */
class NoSave extends Error {}

export class AppleSignIns {
  readonly #helper: FindMyHelper
  #version: VersionAnswer | null = null
  /** Each account's half-done sign-in, and how many of its codes Apple refused. */
  readonly #attempts = new Map<
    AppleAccount,
    { pending: string; sentTo: 'device' | 'sms'; expires: number; refused: number }
  >()
  /** Moved on by each sign-in, sign-out and refusal: a call that began before one saves nothing. */
  readonly #epoch: Record<AppleAccount, number> = { phone: 0, items: 0 }
  /** Sign-in steps and session calls running now. */
  #running = 0
  /** A sign-out asked for the helper to stop, and it hasn't yet: something waited on it. */
  #stopWanted = false

  constructor(helper: FindMyHelper) {
    this.#helper = helper
  }

  /** Sign-ins waiting for a code; for tests. */
  get waiting(): number {
    return this.#attempts.size
  }

  /** What the helper said it is made of, if it has said: never asks it. */
  get knownVersion(): VersionAnswer | null {
    return this.#version
  }

  /** What the helper is made of: asked once per process, and again only after a failure. */
  async version(signal?: AbortSignal): Promise<VersionAnswer> {
    this.#version ??= await this.#helper.version(signal)
    return this.#version
  }

  /** An account's state: signed in while its session is held; else whether Apple refused it. */
  async state(ctx: PluginContext, account: AppleAccount, s: Settings): Promise<AppleState> {
    if (await ctx.secrets.has(SESSION_SECRETS[account])) return 'signed-in'
    const refused = account === 'phone' ? s.applePhoneReauth : s.appleItemsReauth
    return refused ? 'reauth' : 'off'
  }

  /**
   * The Apple sign-in as `presence.status` shows it: its state, since when the held session has
   * held and when Apple ended the last one. A session held from before `since` was kept gets the
   * time of this read.
   */
  async apple(ctx: PluginContext, s: Settings): Promise<Status['apple']> {
    const state = await this.state(ctx, 'phone', s)
    if (state !== 'signed-in') {
      return { state, since: null, endedAt: state === 'reauth' ? s.appleEndedAt : null }
    }
    return { state, since: await this.held(ctx, s), endedAt: null }
  }

  /** Since when the phone's session has held; one from before `since` was kept starts now. */
  async held(ctx: PluginContext, s: Settings): Promise<string> {
    if (s.appleSince !== null) return s.appleSince
    const since = ctx.now().toISOString()
    await saveSettings(ctx, { appleSince: since })
    return since
  }

  /**
   * One step of a sign-in: the Apple ID and password first, then the code alone. A first step
   * without both is refused (400); a code step uses nothing but the code. Neither step runs while
   * the portal is paused (409): nothing talks to Apple then (ADR-0084 decision 4).
   */
  async signIn(ctx: PluginContext, input: Input): Promise<Answer> {
    const step = stepOf(input)
    if (await isPaused(ctx)) {
      throw new ActionError('paused', 'Presence is paused: resume it to sign in to Apple.', 409)
    }
    return this.#busy(ctx, () => this.#step(ctx, 'phone', step))
  }

  async #step(ctx: PluginContext, account: AppleAccount, step: Step): Promise<Answer> {
    const now = ctx.now().getTime()
    for (const [a, attempt] of this.#attempts) {
      if (attempt.expires <= now) this.#attempts.delete(a)
    }
    const failed = (reason: SignInFailure): Answer => {
      ctx.log.info({ account, outcome: reason }, 'presence Apple sign-in failed')
      return { status: 'failed', reason }
    }
    let version: VersionAnswer
    try {
      version = await this.version(ctx.signal)
    } catch (err) {
      return failed(helperErrorKind(err) === 'missing' ? 'no_helper' : 'no_answer')
    }
    // The pinned library can't do this sign-in yet: nothing is sent (ADR-0084 decision 10).
    if (!version.canSignIn[account]) return failed('unsupported')
    const epoch = this.#epoch[account]

    if ('code' in step) {
      const attempt = this.#attempts.get(account)
      if (attempt === undefined) return failed('expired')
      const { code } = step
      let saved
      try {
        saved = await this.#rotate(
          ctx,
          account,
          epoch,
          () => this.#helper.submitCode({ account, pending: attempt.pending, code }, ctx.signal),
          (answer) => answer.session,
        )
      } catch (err) {
        const kind = helperErrorKind(err)
        // Another failure keeps the attempt: the code may still work once Apple answers.
        if (kind !== 'apple-refused' && kind !== 'gone') return failed(failureOf(kind))
        // A refused code keeps the attempt, so the owner can type it again, three codes in all.
        // The last refusal ends it, as it ends the helper's; so does a helper that no longer
        // holds it (`gone`: it started anew). Unless a new first step replaced it meanwhile.
        if (kind === 'apple-refused' && ++attempt.refused < CODE_TRIES) return failed('bad_code')
        if (this.#attempts.get(account) === attempt) this.#attempts.delete(account)
        return failed('expired')
      }
      if (saved === null) return failed('no_answer')
      this.#attempts.delete(account)
      await this.#signedIn(ctx, account)
      return { status: 'signed_in' }
    }

    let answer
    try {
      answer = await this.#rotate(
        ctx,
        account,
        epoch,
        () =>
          this.#helper.signIn(
            { account, appleId: step.appleId, password: step.password },
            ctx.signal,
          ),
        (a) => (a.status === 'signed_in' ? a.session : null),
      )
    } catch (err) {
      const kind = helperErrorKind(err)
      return failed(kind === 'apple-refused' ? 'refused' : failureOf(kind))
    }
    if (answer === null) return failed('no_answer')
    if (answer.status === 'signed_in') {
      this.#attempts.delete(account)
      await this.#signedIn(ctx, account)
      return { status: 'signed_in' }
    }
    // One attempt per account: a new first step replaces the one before it.
    this.#attempts.set(account, {
      pending: answer.pending,
      sentTo: answer.sentTo,
      expires: now + ATTEMPT_MS,
      refused: 0,
    })
    ctx.log.info({ account, outcome: 'code_needed' }, 'presence Apple sign-in waits for a code')
    return { status: 'code_needed', sentTo: answer.sentTo }
  }

  /**
   * Deletes an account's session and forgets that Apple refused it, then stops the helper, so no
   * copy of the session stays in its memory: at once when nothing waits on it, else once nothing
   * does (`#stopWhenIdle`).
   */
  async signOut(ctx: PluginContext, account: AppleAccount): Promise<void> {
    this.#epoch[account]++
    this.#attempts.delete(account)
    await ctx.secrets.delete(SESSION_SECRETS[account])
    await saveSettings(ctx, reauth(account, false, null))
    ctx.log.info({ account, outcome: 'signed_out' }, 'presence Apple signed out')
    this.#stopWanted = true
    await this.#stopWhenIdle(ctx)
  }

  /**
   * Runs one helper call with an account's session; the session it answers is saved the moment
   * it returns. Null when the account is signed out, or was signed in or out while the call ran:
   * nothing is saved then. A session Apple refused is deleted and the account reads `reauth`
   * with the time; the HelperError goes on to the caller.
   */
  async useSession<T extends { session: string }>(
    ctx: PluginContext,
    account: AppleAccount,
    call: (session: string) => Promise<T>,
  ): Promise<T | null> {
    const epoch = this.#epoch[account]
    return this.#busy(ctx, async () => {
      try {
        return await this.#rotate(
          ctx,
          account,
          epoch,
          (current) => (current === null ? Promise.reject(new NoSave()) : call(current)),
          (answer) => answer.session,
        )
      } catch (err) {
        if (err instanceof HelperError && err.kind === 'apple-refused') {
          await this.#refused(ctx, account, epoch)
        }
        throw err
      }
    })
  }

  /** Runs a sign-in step or a session's call; a sign-out's stop waits until none runs. */
  async #busy<T>(ctx: PluginContext, run: () => Promise<T>): Promise<T> {
    this.#running++
    try {
      return await run()
    } finally {
      this.#running--
      await this.#stopWhenIdle(ctx)
    }
  }

  /**
   * Stops the helper a sign-out asked to stop, once nothing waits on it: no sign-in step or
   * session call running (a stop would end it), and no sign-in waiting for its code (the helper
   * holds that half-done sign-in in memory, and a stop would lose it). Until then the helper's
   * own idle stop is the backstop.
   */
  async #stopWhenIdle(ctx: PluginContext): Promise<void> {
    if (!this.#stopWanted || this.#running > 0) return
    const now = ctx.now().getTime()
    for (const attempt of this.#attempts.values()) if (attempt.expires > now) return
    this.#stopWanted = false
    try {
      await this.#helper.stop()
    } catch (err) {
      ctx.log.warn({ kind: helperErrorKind(err) }, 'presence Find My helper did not stop')
    }
  }

  /**
   * One helper call inside `ctx.secrets.rotate`: the session `sessionOf` finds in its answer is
   * saved the moment it returns. An answer with no session, or one that comes after a sign-in or
   * sign-out moved the epoch on, saves nothing. Null when there is no answer to give. A replace
   * rotation: every answer's session takes the place of the one before it, so the log scrubber
   * masks only the newest rather than growing with every poll.
   */
  async #rotate<T>(
    ctx: PluginContext,
    account: AppleAccount,
    epoch: number,
    call: (current: string | null) => Promise<T>,
    sessionOf: (answer: T) => string | null,
  ): Promise<T | null> {
    const got: { answer?: T } = {}
    try {
      await ctx.secrets.rotate(
        SESSION_SECRETS[account],
        async (current) => {
          const answer = await call(current)
          if (this.#epoch[account] !== epoch) throw new NoSave()
          got.answer = answer
          const session = sessionOf(answer)
          if (session === null) throw new NoSave()
          return session
        },
        { replace: true },
      )
    } catch (err) {
      if (!(err instanceof NoSave)) throw err
    }
    return got.answer ?? null
  }

  async #signedIn(ctx: PluginContext, account: AppleAccount): Promise<void> {
    this.#epoch[account]++
    await saveSettings(ctx, reauth(account, false, ctx.now().toISOString()))
    ctx.log.info({ account, outcome: 'signed_in' }, 'presence Apple signed in')
  }

  async #refused(ctx: PluginContext, account: AppleAccount, epoch: number): Promise<void> {
    // A sign-in or sign-out since the call began has the last word.
    if (this.#epoch[account] !== epoch) return
    this.#epoch[account]++
    await ctx.secrets.delete(SESSION_SECRETS[account])
    const at = ctx.now().toISOString()
    await saveSettings(ctx, reauth(account, true, at))
    ctx.log.warn({ account, outcome: 'refused' }, 'presence Apple session refused')
    // The body's Apple row reads it again: unless paused, when nothing is sent.
    if (!(await isPaused(ctx))) ctx.emit(updated, { at })
  }
}
