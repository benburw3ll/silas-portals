// The waits on core's long-lived signals (the poller's backoff, #193; the wait for the poller after
// a start, #195): each one's abort listener goes when it ends, so a long outage never piles them up.
import { getEventListeners } from 'node:events'
import { describe, expect, it } from 'vitest'
import { sleep } from '../src/abort.ts'
import { pollerUp } from '../src/telegram/back.ts'
import type { TelegramStatus } from '../src/telegram/service.ts'

const listeners = (signal: AbortSignal) => getEventListeners(signal, 'abort').length

describe('sleep', () => {
  it('leaves no abort listener behind once a wait ends', async () => {
    const stop = new AbortController()
    for (let i = 0; i < 20; i++) await sleep(1, stop.signal)
    expect(listeners(stop.signal)).toBe(0)
  })

  it('ends at once when the signal aborts, or has aborted', async () => {
    const stop = new AbortController()
    const waiting = sleep(60_000, stop.signal)
    stop.abort()
    await waiting
    await sleep(60_000, stop.signal)
    expect(listeners(stop.signal)).toBe(0)
  })
})

describe('pollerUp', () => {
  it('gives up on a poller that never comes up without leaving listeners on core', async () => {
    const stop = new AbortController()
    const status: TelegramStatus = {
      state: 'error',
      reason: 'no connection',
      lastUpdateAt: null,
      lastErrorCode: null,
      stateSince: null,
      lastPollAt: null,
      failures: 3,
      retryAt: null,
    }
    const up = await pollerUp({
      telegram: { status: () => status },
      signal: stop.signal,
      tickMs: 1,
      giveUpMs: 40,
    })
    expect(up).toBe(false)
    expect(listeners(stop.signal)).toBe(0)
  })
})
