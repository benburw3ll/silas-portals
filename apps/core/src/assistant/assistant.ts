// The assistant (ADR-0011): what it would be told right now, built from its settings, the owner
// profile and every action core offers, and answering a message with it. The hub's Assistant tab
// shows exactly the prompt the tool loop sends. Telegram and the hub's "Try it" box are channels;
// each chat in a channel has its own memory, and the daily limit counts them all.
import type Anthropic from '@anthropic-ai/sdk'
import type { AiModel, OwnerProfile } from '@silas/sdk'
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
  holdReason,
  lateNote,
  toolGroups,
  userTurn,
  type ToolGroup,
} from './prompt.ts'
import { routeTurn, shouldRetry, startsSticky, type Route, type RouteReason } from './route.ts'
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

/** A turn's result, with the model that gave the answer and why; null when no AI ran. */
export interface AskResult extends TurnResult {
  model: AiModel | null
  reason: RouteReason | null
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
      /** /think: the owner asks for the escalation model (#139). */
      think?: boolean
      /** The hub's "Try it" picked this model for the message (#139). */
      model?: AiModel
      /**
       * An old message (#86): when it was sent. Claude sees both times, every call that would
       * change something is held for the owner's OK (`held`), and the answer starts with when
       * it was sent and answered. Chat memory keeps the answer without that line.
       */
      late?: { sentAt: Date }
    } = {},
  ): Promise<AskResult> {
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
        model: null,
        reason: null,
      }
    }
    const t0 = performance.now()
    const turns = settings.limits.memoryTurns
    // Once per message, before the first round: the model never changes inside a message.
    // #140 (portals picked) and #141 (low-budget mode) aren't built yet: not known, and off.
    const route = routeTurn({
      text,
      settings,
      explicit: opts.model ?? (opts.think === true ? settings.model.escalation : null),
      portals: null,
      lowBudget: false,
      last: settings.escalation.sticky ? await this.#memory.lastRoute(channel, chat) : null,
      now: at,
    })
    const deps = { ai: this.#ai, host: this.#host, log: this.#log }
    // A photo that reached the chat is something the owner already got: a retry would take and
    // send another (and wake the camera again), so it doesn't run.
    const sent = { photo: false }
    const send = opts.sendPhoto
    const sendPhoto: PhotoSender | null =
      send === undefined
        ? null
        : async (photo, caption) => {
            sent.photo = true
            await send(photo, caption)
          }
    const input = {
      prompt: this.prompt(settings),
      settings,
      history: await this.#memory.recent(channel, chat, turns),
      message: userTurn(text, at, profile.timeZone, opts.quoted, opts.late?.sentAt),
      signal,
      sendPhoto,
      hold: opts.late === undefined ? null : holdReason(at.getTime() - opts.late.sentAt.getTime()),
    }
    let result = await runTurn(deps, { ...input, model: route.model })
    let answered: Route = route
    if (!signal.aborted && !sent.photo && shouldRetry(route, result, settings)) {
      // Once more on the escalation model, from the same history without the chat model's
      // blocks. It is a second call reserved against the caps like any other; if it can't run
      // or stops before doing anything, the first answer stands.
      const retry = await runTurn(deps, { ...input, model: settings.model.escalation }).catch(
        (err: unknown) => {
          this.#log.warn({ err }, 'assistant retry failed, keeping the first answer')
          return null
        },
      )
      if (retry !== null && !(endedEarly(retry.stop) && retry.ran.length === 0)) {
        result = {
          ...retry,
          tools: [...result.tools, ...retry.tools],
          rounds: result.rounds + retry.rounds,
          usd: result.usd + retry.usd,
          ran: [...result.ran, ...retry.ran],
        }
        answered = { model: settings.model.escalation, reason: 'retry' }
      } else if (retry !== null) {
        result = { ...result, usd: result.usd + retry.usd }
      }
    }
    // A turn that stopped before any tool ran isn't counted or remembered. One that stopped
    // later is, with what ran, so asking again doesn't repeat a write that went through. A
    // retry is part of the same turn: counted and remembered once.
    if (!endedEarly(result.stop) || result.ran.length > 0) {
      await this.#memory.countAsk(day, at)
      await this.#memory.remember(channel, chat, text, result.text, turns, at)
      // Only a real signal starts the sticky window: never a sticky turn (it would renew
      // itself) or a model picked in "Try it".
      if (startsSticky(answered, opts.model !== undefined)) {
        await this.#memory.setLastRoute(channel, chat, answered.model, this.#now())
      }
    }
    // Counts and names only: the message and answer are the owner's.
    this.#log.info(
      {
        channel,
        stop: result.stop,
        model: answered.model,
        reason: answered.reason,
        rounds: result.rounds,
        tools: result.tools,
        held: result.held?.length ?? 0,
        usd: result.usd,
        ms: Math.round(performance.now() - t0),
      },
      'assistant answered',
    )
    const late = opts.late
    return {
      ...result,
      ...(late === undefined
        ? {}
        : {
            text: `${lateNote(late.sentAt, at, profile.timeZone)}

${result.text}`,
          }),
      model: answered.model,
      reason: answered.reason,
    }
  }

  /** Forgets a chat's memory (/reset). */
  async reset(channel: Channel, chat: string): Promise<void> {
    await this.#memory.clear(channel, chat)
  }
}
