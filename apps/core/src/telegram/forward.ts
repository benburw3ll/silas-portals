// The hand-off to v0.1 (ADR-0011): once core polls Telegram, every command and button it doesn't
// own goes to v0.1's hub, which runs it through its own handlers and replies with its own
// messages. A plugin's port claims its command in core, and its line here goes. Core has already
// answered a button press by the time it hands the update over.
import { ActionError } from '@widgetbutler/sdk'
import type { LegacyBridge } from '../legacy/bridge.ts'
import type { Logger } from '../log.ts'
import type { Button, TgUpdate } from './client.ts'
import type { Forwarder } from './dispatch.ts'
import type { Reply } from './format.ts'

/** v0.1's commands, for /help while they still live there (its own HELP's lines). */
export const LEGACY_COMMANDS: readonly string[] = [
  '/status — which widgets are running',
  '/restart &lt;widget&gt; — restart a widget',
  '/hue on|off|&lt;scene&gt; — Hue lights',
  '/ring snap — latest doorbell snapshot · /ring events — recent Ring events',
  '/usage — AI usage summary',
  '/meal — today’s meal checklist · /check &lt;item&gt; · /endday · /plan &lt;change&gt;',
  '/show [widget|all], /hide [widget|all] — show or hide widgets',
]

/** v0.1's /help buttons; their presses are v0.1's too. */
export const LEGACY_HELP_BUTTONS: readonly (readonly Button[])[] = [
  [
    { text: 'Status', callback_data: 'cmd:/status' },
    { text: 'Ring snap', callback_data: 'ring:snap' },
  ],
  [
    { text: 'Usage', callback_data: 'cmd:/usage' },
    { text: 'Meals', callback_data: 'cmd:/meal' },
    { text: 'Hue', callback_data: 'cmd:/hue' },
  ],
]

export const legacyHelp = (): Reply => ({
  text: `<b>Still in v0.1</b>\n${LEGACY_COMMANDS.join('\n')}`,
  buttons: LEGACY_HELP_BUTTONS.map((row) => [...row]),
})

export class LegacyTelegramForwarder implements Forwarder {
  readonly #bridge: LegacyBridge
  readonly #log: Logger

  constructor(bridge: LegacyBridge, log: Logger) {
    this.#bridge = bridge
    this.#log = log
  }

  async forward(update: TgUpdate): Promise<void> {
    let taken: boolean
    try {
      taken = await this.#bridge.handOff(update)
    } catch (err) {
      if (err instanceof ActionError) {
        throw new ActionError(
          'legacy_unavailable',
          "v0.1 isn't answering, so that can't run right now.",
          503,
        )
      }
      throw err
    }
    if (!taken) {
      this.#log.warn('v0.1 ignored a handed-over update: it answers another chat')
      throw new ActionError(
        'legacy_other_chat',
        "v0.1 didn't take that: it answers another chat.",
        409,
      )
    }
  }
}
