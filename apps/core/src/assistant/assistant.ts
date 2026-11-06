// The assistant (ADR-0011): what it would be told right now, built from its settings, the owner
// profile and every action core offers, and answering a message with it. The hub's Assistant tab
// shows exactly the prompt the tool loop sends. Telegram and the hub's "Try it" box are channels;
// each chat in a channel has its own memory, and the daily limit counts them all.
import type Anthropic from '@anthropic-ai/sdk'
import type { OwnerProfile } from '@silas/sdk'
import type { AiService } from '../ai/service.ts'
import type { Logger } from '../log.ts'
import type { PluginHost } from '../plugins/host.ts'
import { dayKey } from '../time.ts'
import type { PhotoSender } from './chat-photo.ts'
import { endedEarly, runTurn, type TurnResult } from './loop.ts'
import type { ChatMemory } from './memory.ts'
import {
  buildSystem,
  claudeTools,
  coreRules,
  toolGroups,
  userTurn,
  type ToolGroup,
} from './prompt.ts'
import type { AssistantSettings } from './settings.ts'
import type { AssistantStore } from './store.ts'

export interface AssistantPrompt {
  groups: ToolGroup[]
  /** The system prompt exactly as it is sent. */
  system: string
  /** The tool definitions exactly as they are sent, in order. */
  tools: Anthropic.Tool[]
}

export interface AssistantView extends AssistantPrompt {
  settings: AssistantSettings
  updatedAt: string | null
  /** The built-in rules as the prompt states them (one drops out while its tool is off). */
  coreRules: string[]
  /** How a message reaches Claude, shown with the time now and a placeholder. */
  userTurn: string
}

/** Where a message came from: a Telegram chat, or the hub's "Try it" box. */
export type Channel = 'telegram' | 'hub'

export interface AssistantDeps {
  store: AssistantStore
  memory: ChatMemory
  host: PluginHost
  ai: AiService
  log: Logger
  profile: () => OwnerProfile
  now?: () => Date
}

export class Assistant {
  readonly store: AssistantStore
  readonly #memory: ChatMemory
  readonly #host: PluginHost
  readonly #ai: AiService
  readonly #log: Logger
  readonly #profile: () => OwnerProfile
  readonly #now: () => Date

  constructor(deps: AssistantDeps) {
    this.store = deps.store
    this.#memory = deps.memory
    this.#host = deps.host
    this.#ai = deps.ai
    this.#log = deps.log.child({ component: 'assistant' })
    this.#profile = deps.profile
    this.#now = deps.now ?? (() => new Date())
  }

  /** The prompt and tools for these settings, as of now. */
  prompt(settings: AssistantSettings = this.store.get()): AssistantPrompt {
    const groups = toolGroups({
      plugins: this.#host.registry.plugins,
      actions: this.#host.actions(),
      settings,
    })
    return {
      groups,
      system: buildSystem(groups, settings, this.#profile()),
      tools: claudeTools(groups, (name) => this.#host.action(name)),
    }
  }

  view(): AssistantView {
    const settings = this.store.get()
    const profile = this.#profile()
    return {
      settings,
      updatedAt: this.store.updatedAt,
      coreRules: coreRules(profile),
      ...this.prompt(settings),
      userTurn: userTurn('<the message>', this.#now(), profile.timeZone),
    }
  }

  /**
   * Answers one message: the daily limit first, then the tool loop over this chat's memory, and
   * the question and answer remembered. `sendPhoto` takes tools' chat photos to the chat
   * (Telegram); without it, Claude is told there's no chat to send them to.
   *
   * `signal` cancels the turn and carries why: abort it with `AbortSignal.timeout()` for a
   * deadline, or with any other reason (core stopping). A cancelled turn doesn't throw: it
   * answers with why it stopped and what its tools already did (`stop` is `deadline` or
   * `cancelled`). A cap or an AI error after a tool ran answers the same way; an AI error
   * before any tool ran is thrown as it is (an ActionError has a message for the owner).
   */
  async ask(
    channel: Channel,
    chat: string,
    text: string,
    signal: AbortSignal,
    opts: {
      sendPhoto?: PhotoSender
      /**
       * The words of the earlier message the owner replied to (Telegram, #196). Context for this
       * turn only: chat memory keeps just what the owner typed.
       */
      quoted?: string
    } = {},
  ): Promise<TurnResult> {
    const settings = this.store.get()
    const profile = this.#profile()
    const at = this.#now()
    const day = dayKey(at, profile.timeZone)
    const cap = settings.limits.asksPerDay
    if ((await this.#memory.asked(day)) >= cap) {
      return {
        text: `Daily limit of ${String(cap)} questions reached. Resets at midnight.`,
        tools: [],
        rounds: 0,
        usd: 0,
        stop: 'answered',
        ran: [],
      }
    }
    const t0 = performance.now()
    const turns = settings.limits.memoryTurns
    const result = await runTurn(
      { ai: this.#ai, host: this.#host, log: this.#log },
      {
        prompt: this.prompt(settings),
        settings,
        history: await this.#memory.recent(channel, chat, turns),
        message: userTurn(text, at, profile.timeZone, opts.quoted),
        signal,
        sendPhoto: opts.sendPhoto ?? null,
      },
    )
    // A turn that stopped before any tool ran isn't counted or remembered. One that stopped
    // later is, with what ran, so asking again doesn't repeat a write that went through.
    if (!endedEarly(result.stop) || result.ran.length > 0) {
      await this.#memory.countAsk(day, at)
      await this.#memory.remember(channel, chat, text, result.text, turns, at)
    }
    // Counts and names only: the message and answer are the owner's.
    this.#log.info(
      {
        channel,
        stop: result.stop,
        rounds: result.rounds,
        tools: result.tools,
        usd: result.usd,
        ms: Math.round(performance.now() - t0),
      },
      'assistant answered',
    )
    return result
  }

  /** Forgets a chat's memory (/reset). */
  async reset(channel: Channel, chat: string): Promise<void> {
    await this.#memory.clear(channel, chat)
  }
}
