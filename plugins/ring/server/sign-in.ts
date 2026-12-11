// ring.signIn: v0.1's login.mjs, as two calls from the widget instead of a console. The email and
// password go to Ring only; Ring answers with a request for its 2FA code, which the second call
// brings. Only the resulting refresh token is kept (stored with rotate, as Ring's refreshes are).
// The email, password and code are never logged or stored; the half-done sign-in waits in memory
// for 10 minutes at most.
import { randomUUID } from 'node:crypto'
import type { PluginContext } from '@silas/sdk'
import type { z } from 'zod'
import type { signIn } from '../contract.ts'
import { short } from './format.ts'
import {
  RingTimeout,
  within,
  type CoreRing,
  type RingLogSink,
  routeRingLogs,
} from './ring-client.ts'

/** What the plugin uses of ring-client-api's RingRestClient. */
export interface RestClientLike {
  /** Ring's words on where it sent the 2FA code, once it has asked for one. */
  promptFor2fa?: string | undefined
  getCurrentAuth(): Promise<{ refresh_token: string }>
  getAuth(twoFactorAuthCode?: string): Promise<{ refresh_token: string }>
  clearTimeouts(): void
}

export type RestClientFactory = (
  auth: { email: string; password: string },
  log: RingLogSink,
) => Promise<RestClientLike>

export const createRestClient: RestClientFactory = async (auth, log) => {
  await routeRingLogs(log)
  const { RingRestClient } = await import('ring-client-api/rest-client')
  return new RingRestClient(auth)
}

/** How long a sign-in waits for its 2FA code. */
export const ATTEMPT_MS = 10 * 60_000
/** Each call to Ring's sign-in; it retries unanswered requests forever on its own. */
const AUTH_MS = 45_000

type Input = z.output<typeof signIn.input>
type Result = z.input<typeof signIn.output>

export class SignIns {
  readonly #factory: RestClientFactory
  readonly #core: CoreRing
  readonly #attempts = new Map<
    string,
    { client: RestClientLike; expires: number; timer: ReturnType<typeof setTimeout> }
  >()

  constructor(factory: RestClientFactory, core: CoreRing) {
    this.#factory = factory
    this.#core = core
  }

  /** Sign-ins waiting for a code; for tests. */
  get waiting(): number {
    return this.#attempts.size
  }

  /** Drops an attempt with its timer and its client, which holds the email and password. */
  #forget(id: string): void {
    const a = this.#attempts.get(id)
    if (a === undefined) return
    clearTimeout(a.timer)
    a.client.clearTimeouts()
    this.#attempts.delete(id)
  }

  /**
   * An attempt never finished goes at 10 minutes, not at the next sign-in. Made here, from the id
   * alone, so the timer holds nothing of the sign-in's input.
   */
  #expire(id: string): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => {
      this.#forget(id)
    }, ATTEMPT_MS)
    timer.unref()
    return timer
  }

  async run(ctx: PluginContext, input: Input): Promise<Result> {
    const now = ctx.now().getTime()
    for (const [id, a] of this.#attempts) if (a.expires <= now) this.#forget(id)
    const values = [input.email, input.password, ...(input.code === undefined ? [] : [input.code])]
    const failed = (err: unknown): Result => ({
      status: 'failed',
      message:
        err instanceof RingTimeout
          ? "Ring didn't answer. Try again in a minute."
          : short(this.#core.scrub(err instanceof Error ? err.message : 'Sign-in failed.'), 200),
    })
    return await this.#core.signingIn(ctx, values, async () => {
      if (input.code !== undefined) {
        const id = input.attempt ?? ''
        const attempt = this.#attempts.get(id)
        if (attempt === undefined) {
          return {
            status: 'failed',
            message: 'That sign-in has expired. Start again with your email and password.',
          }
        }
        try {
          const auth = await within(attempt.client.getAuth(input.code), AUTH_MS, ctx.signal)
          this.#forget(id)
          await this.#core.store(ctx, auth.refresh_token)
          return { status: 'signed_in' }
        } catch (err) {
          // The attempt stays, so the owner can type the code again (v0.1's login asked again).
          ctx.log.info({}, 'Ring refused the 2FA code')
          return failed(err)
        }
      }
      const client = await this.#factory(
        { email: input.email, password: input.password },
        this.#core.sink,
      )
      try {
        const auth = await within(client.getCurrentAuth(), AUTH_MS, ctx.signal)
        client.clearTimeouts()
        await this.#core.store(ctx, auth.refresh_token)
        return { status: 'signed_in' }
      } catch (err) {
        const prompt = client.promptFor2fa
        if (prompt !== undefined && prompt !== '' && !(err instanceof RingTimeout)) {
          const attempt = randomUUID()
          this.#attempts.set(attempt, {
            client,
            expires: now + ATTEMPT_MS,
            timer: this.#expire(attempt),
          })
          ctx.log.info({}, 'Ring asked for a 2FA code')
          return { status: 'code_needed', attempt, prompt }
        }
        client.clearTimeouts()
        ctx.log.info({}, 'Ring refused the sign-in')
        return failed(err)
      }
    })
  }
}
