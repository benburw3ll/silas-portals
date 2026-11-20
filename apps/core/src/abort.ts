// Time limits for plugin code. A signal only asks code to stop; these helpers stop waiting for
// it, so a hung action or job can't hold up its caller or core's shutdown.

/** Settles like `promise`, or rejects with the signal's reason as soon as it aborts. */
export function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      // The promise is still running: a later rejection of it must not go unhandled.
      promise.catch(() => undefined)
      reject(signal.reason as Error)
      return
    }
    const onAbort = () => {
      reject(signal.reason as Error)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    void promise.then(resolve, reject).finally(() => {
      signal.removeEventListener('abort', onAbort)
    })
  })
}

/**
 * Waits `ms`, or less when the signal aborts first; never rejects. Its abort listener goes when
 * the wait ends, so a loop of waits on one long-lived signal (the poller's backoff, the wait for
 * the poller after a start) never piles listeners up on it.
 */
export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
  })
}

/** True when the signal aborted because an AbortSignal.timeout() ran out. */
export const timedOut = (signal: AbortSignal): boolean =>
  signal.aborted && (signal.reason as Error | undefined)?.name === 'TimeoutError'
