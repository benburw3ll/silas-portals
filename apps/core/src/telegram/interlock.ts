// Whether core may poll the bot it is set to use (ADR-0011). Only one getUpdates poller can run
// per bot token, and v0.1's hub polls the real bot until the Telegram cutover. A dev bot is
// never v0.1's, so core may always poll it. For the live bot with a legacy root, v0.1 must say
// its poller is off: its /api/health (M3.5's migration switch), or, while its hub is down, its
// data\hub\config.json. Checked at `cli telegram enable` and at every core start.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { Config } from '../config.ts'
import { parseJsonOrUndefined, stripBom } from '../legacy/text.ts'

const Health = z.object({ telegramPoller: z.boolean().optional() })
const HubConfig = z.object({ poller: z.unknown().optional() })

/** A reason core must not poll, or null when it may. */
export async function telegramInterlock(
  config: Pick<Config, 'telegramKey' | 'legacyRoot' | 'legacyHubUrl'>,
): Promise<string | null> {
  if (config.telegramKey !== 'live' || config.legacyRoot === null) return null
  let health: z.output<typeof Health> | null = null
  try {
    const res = await fetch(new URL('/api/health', config.legacyHubUrl), {
      signal: AbortSignal.timeout(5_000),
    })
    if (res.ok) health = Health.parse(await res.json())
  } catch {
    // The hub is down: its config file decides.
  }
  if (health !== null) {
    if (health.telegramPoller === false) return null
    if (health.telegramPoller === true) {
      return 'v0.1’s hub is polling the live bot; set "poller": false in its data\\hub\\config.json and restart it first'
    }
    return 'v0.1’s hub doesn’t report its poller; it needs the Telegram migration switch (M3.5)'
  }
  const file = join(config.legacyRoot, 'data', 'hub', 'config.json')
  const raw = await readFile(file, 'utf8').catch(() => null)
  const parsed = HubConfig.safeParse(raw === null ? undefined : parseJsonOrUndefined(stripBom(raw)))
  if (parsed.success && parsed.data.poller === false) return null
  return 'v0.1’s hub isn’t answering, and its data\\hub\\config.json doesn’t switch its poller off'
}
