// Whether core may poll the bot it is set to use (ADR-0011). Only one getUpdates poller can run
// per bot token, and v0.1's hub polls the real bot until the Telegram cutover. A dev bot is
// never v0.1's, so core may always poll it.
import type { Config } from '../config.ts'

/** A reason core must not poll yet, or null when it may. */
export function telegramInterlock(
  config: Pick<Config, 'telegramKey' | 'legacyRoot'>,
): Promise<string | null> {
  if (config.telegramKey !== 'live' || config.legacyRoot === null) return Promise.resolve(null)
  return Promise.resolve(
    "v0.1's hub may still be polling the live bot, and core can't check that until v0.1's " +
      'migration switch lands (M3.6)',
  )
}
