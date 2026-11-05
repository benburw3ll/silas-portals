// The hand-off to v0.1 (ADR-0011): once core polls Telegram, every command and button it doesn't
// own goes to v0.1's hub, which runs it through its own handlers and replies with its own
// messages. A plugin's port claims its command in core, and its line here goes. Core has already
// answered a button press by the time it hands the update over.
import { ActionError } from '@widgetbutler/sdk'
import type { LegacyBridge } from '../legacy/bridge.ts'
import type { Logger } from '../log.ts'
import type { Button, TgUpdate } from './client.ts'
import type { Forwarder } from './dispatch.ts'
import { CORE_CALLBACK, type Reply } from './format.ts'

/**
 * v0.1's commands, for /help while they still live there (its own HELP's lines), each with the
 * command a plugin answers in core once it's cut over (ADR-0014).
 */
export const LEGACY_COMMANDS: readonly { command: string; line: string }[] = [
  { command: 'status', line: '/status — which widgets are running' },
  { command: 'restart', line: '/restart &lt;widget&gt; — restart a widget' },
  { command: 'hue', line: '/hue on|off|&lt;scene&gt; — Hue lights' },
  {
    command: 'ring',
    line: '/ring snap — latest doorbell snapshot · /ring events — recent Ring events',
  },
  { command: 'usage', line: '/usage — AI usage summary' },
  {
    command: 'meal',
    line: '/meal — today’s meal checklist · /check &lt;item&gt; · /endday · /plan &lt;change&gt;',
  },
  { command: 'show', line: '/show [widget|all], /hide [widget|all] — show or hide widgets' },
]

/** v0.1's /help buttons; their presses are v0.1's too, unless a plugin took the command over. */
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

/**
 * v0.1's part of /help. A command a cut-over plugin answers in core (`inCore`) leaves the list, and
 * its button runs core's command ("wb:/meal") instead of v0.1's ("cmd:/meal"), so it never
 * answers from v0.1's stale files. In shadow mode, or after a rollback, both stay v0.1's.
 */
export function legacyHelp(inCore: (command: string) => boolean = () => false): Reply {
  const lines = LEGACY_COMMANDS.filter((c) => !inCore(c.command)).map((c) => c.line)
  const buttons = LEGACY_HELP_BUTTONS.map((row) =>
    row.map((b) => {
      const command = /^cmd:\/([a-z_]+)$/.exec(b.callback_data)?.[1]
      return command !== undefined && inCore(command)
        ? { text: b.text, callback_data: `${CORE_CALLBACK}/${command}` }
        : b
    }),
  )
  return { text: `<b>Still in v0.1</b>\n${lines.join('\n')}`, buttons }
}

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
