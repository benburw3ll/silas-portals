// How core sends to Telegram (#194). Every try has a time limit, and a send as a whole has one
// too, tries and waits together. A try is repeated only when it surely did not land: Telegram
// asked core to slow down (429, after the wait it names), its server failed (5xx), or core never
// reached it. Any other refusal is final. So is a try with no clear answer (its time limit ran
// out, or the connection broke mid-way): Telegram may already show it, and the same reply twice
// is worse than a gap the log explains. Retries live here only: a failed send never runs a turn,
// a tool or an AI call again.
import { abortable, timedOut } from '../abort.ts'
import { MAX_RETRY_AFTER_MS, TelegramError, TelegramUnreachable } from './client.ts'

/** One try of a text message, an edit or a button's answer. */
export const SEND_TRY_MS = 20_000
/** One try of a photo: up to 10 MB going up. */
export const PHOTO_TRY_MS = 60_000
/** Waits before the second and the third try; there is no fourth. */
export const SEND_BACKOFF_MS = [1_000, 3_000] as const
/** The longest one send may take, tries and waits together. */
export const SEND_BUDGET_MS = 60_000

export interface TryOptions {
  /** Try again when a try surely did not land (the default). Alerts send once: #209 is theirs. */
  retry?: boolean
  /** Tests skip the waits. */
  sleep?: (ms: number) => Promise<void>
}

const realSleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms)
  })

/**
 * Runs one send, tried again as the policy above says. `send` gets each try's signal; a client
 * that ignores it is stopped waiting for all the same. Throws the last try's error.
 */
export async function trySend<T>(
  what: 'message' | 'photo',
  send: (signal: AbortSignal) => Promise<T>,
  opts: TryOptions = {},
): Promise<T> {
  const sleep = opts.sleep ?? realSleep
  const start = Date.now()
  const tryMs = what === 'photo' ? PHOTO_TRY_MS : SEND_TRY_MS
  for (let attempt = 0; ; attempt++) {
    const left = SEND_BUDGET_MS - (Date.now() - start)
    const signal = AbortSignal.timeout(Math.max(1, Math.min(tryMs, left)))
    try {
      return await abortable(send(signal), signal)
    } catch (err) {
      const wait = opts.retry === false ? null : retryWait(err, signal, attempt)
      if (wait === null || Date.now() - start + wait >= SEND_BUDGET_MS) throw err
      await sleep(wait)
    }
  }
}

/** How long to wait before trying again, or null when this failure is final. */
function retryWait(err: unknown, signal: AbortSignal, attempt: number): number | null {
  const backoff = SEND_BACKOFF_MS[attempt]
  if (backoff === undefined || timedOut(signal)) return null
  if (err instanceof TelegramUnreachable) return err.mayHaveLanded ? null : backoff
  if (!(err instanceof TelegramError)) return null
  if (err.code === 429) {
    // Telegram's own wait wins over a shorter one of core's.
    return Math.max(backoff, Math.min((err.retryAfter ?? 0) * 1000, MAX_RETRY_AFTER_MS))
  }
  return err.code >= 500 ? backoff : null
}

/** A failed send for the log: what kind of failure, never Telegram's words (they may quote). */
export function sendFailure(err: unknown): {
  error: string
  code: number | null
  mayHaveLanded: boolean
} {
  const name = err instanceof Error ? err.name : typeof err
  return {
    error: name,
    code: err instanceof TelegramError ? err.code : null,
    mayHaveLanded:
      name === 'TimeoutError' || (err instanceof TelegramUnreachable && err.mayHaveLanded),
  }
}
