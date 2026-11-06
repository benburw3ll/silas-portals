// The Telegram poller's live state in words, for `cli doctor` and `cli telegram status` (#195).
// With core running, its /v1/health says what the poller is doing; with none, one getMe says
// whether the token works. Neither ever polls: a second getUpdates would cause the very 409 (#193)
// it is meant to report.
import { TelegramError, TelegramNotConfigured, type TelegramClient } from './client.ts'

export type LiveLevel = 'ok' | 'warn' | 'fail'

export interface LiveTelegram {
  state: string
  reason: string | null
  since: string | null
}

/** How long `getMe` may take before the check says Telegram didn't answer. */
export const GET_ME_TIMEOUT_MS = 5_000

/** The poller's state from a running core's health; null for a core from before it said. */
export function liveOf(health: Record<string, unknown>): LiveTelegram | null {
  const { telegram, telegramReason, telegramSince } = health
  if (typeof telegram !== 'string') return null
  return {
    state: telegram,
    reason: typeof telegramReason === 'string' ? telegramReason : null,
    since: typeof telegramSince === 'string' ? telegramSince : null,
  }
}

/** One poller state as a check: polling is fine, a stopped, conflicted or refused one is not. */
export function describeLive(live: LiveTelegram): { level: LiveLevel; detail: string } {
  const since = live.since === null ? '' : ` (since ${live.since})`
  const cause = live.reason === null ? '' : `: ${live.reason}`
  switch (live.state) {
    case 'polling':
      return { level: 'ok', detail: `polling${since}` }
    case 'off':
      return { level: 'ok', detail: "off: core doesn't poll the bot" }
    case 'starting':
      return { level: 'warn', detail: `starting${since}` }
    case 'rate-limited':
      return { level: 'warn', detail: `rate-limited${cause}${since}; core waits and tries again` }
    case 'stopped':
      return { level: 'fail', detail: `stopped: core isn't polling the bot${since}` }
    default:
      return { level: 'fail', detail: `${live.state}${cause}${since}; core keeps trying` }
  }
}

/**
 * One getMe with the home's token, when no core runs to say. Prints the bot's username only,
 * never the token, and never an error's own words (a network error could carry the URL).
 */
export async function checkToken(
  client: TelegramClient,
  timeoutMs = GET_ME_TIMEOUT_MS,
): Promise<{ level: LiveLevel; detail: string }> {
  try {
    const me = await client.getMe(AbortSignal.timeout(timeoutMs))
    const who = me.username === null ? 'the bot' : `@${me.username}`
    return { level: 'ok', detail: `token works (${who}); core isn't running, so nothing polls it` }
  } catch (err) {
    if (err instanceof TelegramNotConfigured) return { level: 'fail', detail: 'no token stored' }
    if (err instanceof TelegramError && (err.code === 401 || err.code === 404)) {
      return { level: 'fail', detail: `Telegram refused the token (${String(err.code)})` }
    }
    const why =
      err instanceof TelegramError
        ? `Telegram answered ${String(err.code)}`
        : `Telegram didn't answer within ${String(timeoutMs / 1000)} s`
    return { level: 'warn', detail: `couldn't check the token: ${why}` }
  }
}
