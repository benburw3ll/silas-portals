// The assistant (ADR-0011): what it would be told right now, built from its settings, the owner
// profile and every action core offers, and answering a message with it. The hub's Silas page
// shows the prompt with every portal's tools; a message carries only the tools of the portals it
// touches (select.ts, #140). Telegram and the hub's "Try it" box are channels; each chat in a
// channel has its own memory, and the daily limit counts them all. The desktop prompt is a third
// channel (ADR-0049): its turn plans, so every change is held for the owner's Save.
import type Anthropic from '@anthropic-ai/sdk'
import type { AiImageType, AiModel, May, OwnerProfile, PluginDef, PortalStatus } from '@silas/sdk'
import type { AiService } from '../ai/service.ts'
import type { DailySummary } from '../daily/summary.ts'
import type { EventBus } from '../events/bus.ts'
import type { Logger } from '../log.ts'
import {
  fit,
  MASTERS_CHARS,
  MasterStore,
  ONE_MASTER_CHARS,
  renderMaster,
  todayPart,
} from '../masters/masters.ts'
import type { PluginHost } from '../plugins/host.ts'
import { PortalStatuses } from '../plugins/status.ts'
import { clockTime, dayKey } from '../time.ts'
import type { PhotoSender } from './chat-photo.ts'
import { endedEarly, runTurn, type TurnResult } from './loop.ts'
import type { ChatMemory } from './memory.ts'
import { noteLine, withNotes, type SentNote } from './notes.ts'
import type { ProgressListener } from './progress.ts'
import {
  ASSISTANT_PLUGIN,
  buildSystem,
  claudeTools,
  coreRules,
  holdReason,
  isAttached,
  MAX_STRICT_TOOLS,
  lateNote,
  offeredTools,
  planReason,
  sentStamp,
  toolGroups,
  userTurn,
  withStatuses,
  type ToolGroup,
} from './prompt.ts'
import { routeTurn, shouldRetry, startsSticky, type Route, type RouteReason } from './route.ts'
import {
  aiRouter,
  leftForFollowUp,
  planPortals,
  PortalTermsCache,
  RECENT_MS,
  touchedPortals,
  type PortalInfo,
  type Selection,
  type SelectReason,
} from './select.ts'
import type { AssistantSettings } from './settings.ts'
import type { AssistantStore } from './store.ts'

export interface AssistantPrompt {
  /** The groups whose tools are sent. */
  groups: ToolGroup[]
  /** The system prompt exactly as it is sent. */
  system: string
  /** The tool definitions exactly as they are sent, in order. */
  tools: Anthropic.Tool[]
}

export interface AssistantView extends AssistantPrompt {
  settings: AssistantSettings
  updatedAt: string | null
  /** The built-in rules as the prompt states them (a line drops out while its tool is off). */
  coreRules: string[]
  /** How a message reaches Claude, shown with the time now and a placeholder. */
  userTurn: string
}

/** A turn's result, with the model that gave the answer and why; null when no AI ran. */
export interface AskResult extends TurnResult {
  model: AiModel | null
  reason: RouteReason | null
  /** The portals whose tools the message carried (#140), and why; none when no AI ran. */
  portals: string[]
  allPortals: boolean
  portalReason: SelectReason | null
  /**
   * A plan turn only (#975): the names of the portals with a write tool that the turn could not
   * carry, which the answer names too; absent when none.
   */
  leftOut?: string[]
}

/** Where a message came from: a Telegram chat, the hub's "Try it" box, or the desktop prompt. */
export type Channel = 'telegram' | 'hub' | 'desktop'

/** Each channel's door as its user turn names it (#144); the system prompt never does. */
export const DOORS: Readonly<Record<Channel, string>> = {
  telegram: 'Telegram',
  hub: 'the hub',
  desktop: 'the desktop',
}

/** What a plan turn's answer ends with when it could not carry every portal (#975). */
export const leftOutLine = (names: readonly string[]): string =>
  `Not on this plan's list of portals: ${names.join(', ')}. Name one in your message to include it.`

/** How much of a saved plan's line chat memory keeps per item. */
const PLAN_NOTE_CHARS = 300

export interface AssistantDeps {
  store: AssistantStore
  /** The owner's values for the portal masters (ADR-0025); none: the shipped ones. */
  masters?: MasterStore
  /**
   * The daily summary (#108): a turn gets today's and the last days' lines of the portals it
   * touches. Without it, today's lines are asked of each portal at each message.
   */
  daily?: DailySummary
  memory: ChatMemory
  host: PluginHost
  ai: AiService
  log: Logger
  profile: () => OwnerProfile
  /** Refreshes a portal's terms after it emits "<id>.updated"; without it they load once. */
  bus?: EventBus
  now?: () => Date
}

/** The portals Silas has tools for, as selection sees them, in the groups' order. */
export const portalsOf = (
  groups: readonly ToolGroup[],
  plugins: readonly {
    manifest: {
      id: string
      name?: string
      description?: string
      keywords?: readonly string[]
      master?: unknown
    }
  }[],
): PortalInfo[] => {
  const withTools = groups
    .filter((g) => g.key !== ASSISTANT_PLUGIN && g.tools.some((t) => t.on))
    .map((g) => ({
      id: g.key,
      name: g.name,
      about: g.about,
      keywords: plugins.find((p) => p.manifest.id === g.key)?.manifest.keywords ?? [],
    }))
  // A portal with a master and no tools brings its master and no tools (ADR-0025).
  const masterOnly = plugins
    .filter(
      (p) => p.manifest.master !== undefined && !withTools.some((w) => w.id === p.manifest.id),
    )
    .map(({ manifest: m }) => ({
      id: m.id,
      name: m.name ?? m.id,
      about: (m.description ?? '').replace(/\.$/, ''),
      keywords: m.keywords ?? [],
    }))
  const order = plugins.map((p) => p.manifest.id)
  return [...withTools, ...masterOnly].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
}

/** The portals whose tools a turn called. Core's own aren't a portal. */
function calledPortals(sent: readonly ToolGroup[], called: readonly string[]): string[] {
  const owner = new Map(sent.flatMap((g) => g.tools.map((t) => [t.tool, g.key] as const)))
  const used = new Set(called.flatMap((tool) => owner.get(tool) ?? []))
  return sent.map((g) => g.key).filter((k) => k !== ASSISTANT_PLUGIN && used.has(k))
}

export class Assistant {
  readonly store: AssistantStore
  /** Each portal's state (#206): one that needs setup offers Silas no tools. */
  readonly portals: PortalStatuses
  readonly #memory: ChatMemory
  readonly #host: PluginHost
  readonly #ai: AiService
  readonly #log: Logger
  readonly #profile: () => OwnerProfile
  readonly #now: () => Date
  readonly #terms: PortalTermsCache
  readonly #masters: MasterStore
  readonly #daily: DailySummary | undefined

  constructor(deps: AssistantDeps) {
    this.store = deps.store
    this.#memory = deps.memory
    this.#host = deps.host
    this.#ai = deps.ai
    this.#log = deps.log.child({ component: 'assistant' })
    this.#profile = deps.profile
    this.#now = deps.now ?? (() => new Date())
    this.#masters = deps.masters ?? new MasterStore(null)
    this.#daily = deps.daily
    this.#terms = new PortalTermsCache({
      host: deps.host,
      log: this.#log,
      ...(deps.bus === undefined ? {} : { bus: deps.bus }),
    })
    this.portals = new PortalStatuses({
      host: deps.host,
      log: this.#log,
      ...(deps.bus === undefined ? {} : { bus: deps.bus }),
    })
  }

  #groups(settings: AssistantSettings): ToolGroup[] {
    return toolGroups({
      plugins: this.#host.registry.plugins,
      actions: this.#host.actions(),
      settings,
      masters: this.#masters,
    })
  }

  /** Core's AI service: a door turns a voice note into text with it (#212). */
  get ai(): AiService {
    return this.#ai
  }

  /**
   * What an action may do now (ADR-0025), with the owner's values read afresh: checked again
   * when #86's Run button is pressed. An action that isn't one of Silas's tools is `never`.
   */
  async may(action: string): Promise<May> {
    await this.#masters.refresh()
    const tool = this.#groups(this.store.get())
      .flatMap((g) => g.tools)
      .find((t) => t.action === action)
    return tool?.may ?? 'never'
  }

  /**
   * The masters of the attached portals (all when `attached` is null), rendered from their
   * charters and the owner's values in the plugins' order, and fitted to the per-turn limits.
   */
  #masterTexts(groups: readonly ToolGroup[], attached: ReadonlySet<string> | null): string[] {
    // A portal that needs setup offers no tools, so its master names none to wait for (#206).
    const asks = new Map(
      groups.map((g) => [
        g.key,
        g.setup === undefined
          ? g.tools.filter((t) => t.on && t.may === 'ask').map((t) => t.tool)
          : [],
      ]),
    )
    const parts = this.#mastered(attached).flatMap((p) => {
      const master = p.manifest.master
      if (master === undefined) return []
      const text = renderMaster({
        name: p.manifest.name,
        master,
        values: this.#masters.values(p.manifest.id),
        asks: asks.get(p.manifest.id) ?? [],
      })
      return text === '' ? [] : [{ id: p.manifest.id, text }]
    })
    return fit(parts, { one: ONE_MASTER_CHARS, total: MASTERS_CHARS }, this.#log, 'master text')
  }

  /** The running portals with a master that a selection loads (all when `attached` is null). */
  #mastered(attached: ReadonlySet<string> | null): PluginDef[] {
    return this.#host.registry.plugins.filter(
      (p) => p.manifest.master !== undefined && (attached === null || attached.has(p.manifest.id)),
    )
  }

  /**
   * The prompt and tools for these settings, as of now: every portal's tools, or only the
   * `picked` portals' and core's own (#140). A portal that needs setup (`statuses`, #206) offers
   * no tools, and the prompt names its step instead; none given: every portal is ready. For the
   * same settings, portals and setup states, the tools and the system prompt are the same byte
   * for byte, so consecutive messages read the cache.
   */
  prompt(
    settings: AssistantSettings = this.store.get(),
    picked: Selection | null = null,
    statuses: ReadonlyMap<string, PortalStatus> = new Map(),
  ): AssistantPrompt {
    const all = withStatuses(this.#groups(settings), statuses)
    const attached = picked === null || picked.all ? null : new Set(picked.ids)
    // In the picked order: the plugins' own, but for a plan turn that puts the named ones first.
    const at = (key: string) => (picked === null || picked.all ? -1 : picked.ids.indexOf(key))
    const groups = all
      .filter((g) => isAttached(g.key, attached))
      .map((g, i) => ({ g, i, k: g.key === ASSISTANT_PLUGIN ? Infinity : at(g.key) }))
      .sort((a, b) => a.k - b.k || a.i - b.i)
      .map(({ g }) => g)
    return {
      groups,
      system: buildSystem(
        all,
        settings,
        this.#profile(),
        attached,
        this.#masterTexts(all, attached),
      ),
      tools: claudeTools(groups, (name) => this.#host.action(name)),
    }
  }

  async view(): Promise<AssistantView> {
    const settings = this.store.get()
    const profile = this.#profile()
    const statuses = await this.portals.all()
    const prompt = this.prompt(settings, null, statuses)
    return {
      settings,
      updatedAt: this.store.updatedAt,
      coreRules: coreRules(profile, new Set(offeredTools(prompt.groups).map((t) => t.action))),
      ...prompt,
      userTurn: userTurn(
        '<the message>',
        this.#now(),
        profile.timeZone,
        undefined,
        undefined,
        undefined,
        undefined,
        '<the door>',
      ),
    }
  }

  /**
   * The portals a message touches (select.ts): named in it or in the message it replies to, left
   * by the chat's last turn under RECENT_MS ago (with those of the portals that sent something
   * since, #208), or picked by the router. Once per message.
   */
  async #select(
    channel: Channel,
    chat: string,
    text: string,
    opts: { quoted?: string; think?: boolean },
    settings: AssistantSettings,
    at: Date,
    signal: AbortSignal,
  ): Promise<Selection> {
    const portals = portalsOf(this.#groups(settings), this.#host.registry.plugins)
    const said = opts.quoted === undefined ? text : `${opts.quoted}\n${text}`
    return await touchedPortals({
      text,
      ...(opts.quoted === undefined ? {} : { quoted: opts.quoted }),
      portals,
      terms: await this.#terms.get(),
      recent: await this.#memory.followUp(channel, chat, at, RECENT_MS),
      think: opts.think === true,
      // #141 (low-budget mode) isn't built yet: off.
      lowBudget: false,
      router: aiRouter({ ai: this.#ai, log: this.#log, text: said, signal }),
    })
  }

  /**
   * The portals of a plan turn (#975, select.ts `planPortals`): every portal that is on, set up
   * and has a tool that changes something; no router call. `left` are the names of those it
   * could not carry.
   */
  async #selectPlan(
    text: string,
    settings: AssistantSettings,
    statuses: ReadonlyMap<string, PortalStatus>,
  ): Promise<{ picked: Selection; left: string[] }> {
    const groups = withStatuses(this.#groups(settings), statuses)
    const writes = (g: ToolGroup) =>
      g.setup === undefined &&
      g.tools.some((t) => t.on && (this.#host.action(t.action)?.contract.mutates ?? false))
    const counts = new Map(groups.map((g) => [g.key, offeredTools([g]).length]))
    const portals = portalsOf(groups.filter(writes), this.#host.registry.plugins).map((p) => ({
      ...p,
      tools: counts.get(p.id) ?? 0,
    }))
    const { picked, left } = planPortals({
      text,
      portals,
      terms: await this.#terms.get(),
      ownTools: counts.get(ASSISTANT_PLUGIN) ?? 0,
      strictTools: MAX_STRICT_TOOLS,
    })
    const name = new Map(portals.map((p) => [p.id, p.name]))
    return { picked, left: left.map((id) => name.get(id) ?? id) }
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
       * Silas started this turn (a job, the morning brief): an `ask` call is held for the owner's
       * Run button instead of running; only `auto` runs (ADR-0025).
       */
      started?: boolean
      /**
       * An old message (#86): when it was sent. Claude sees both times, every call that would
       * change something is held for the owner's OK (`held`), and the answer starts with when
       * it was sent and answered. Chat memory keeps the answer without that line.
       */
      late?: { sentAt: Date }
      /** Hears the answer as it is written (#210); the door decides how to show it. */
      onProgress?: ProgressListener
      /**
       * A photo the owner sent (#211): Claude sees it beside `text` in this turn's calls, each
       * reserved against the caps with the image counted. Chat memory keeps `text` only.
       */
      image?: { mediaType: AiImageType; data: Uint8Array }
      /** The words are a voice note's text (#212): Claude is told names may be misheard. */
      spoken?: boolean
      /**
       * A turn from the desktop prompt (ADR-0049, #975): every call of an action that changes
       * something is held (`held`), whatever `may` says, and reads run. It carries the tools of
       * every portal with a write tool, and no router call picks them.
       */
      plan?: boolean
    } = {},
  ): Promise<AskResult> {
    const settings = this.store.get()
    // A change made with `cli masters` reaches a running core here.
    await this.#masters.refresh()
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
        portals: [],
        allPortals: false,
        portalReason: null,
      }
    }
    const t0 = performance.now()
    const turns = settings.limits.memoryTurns
    // Each portal's state, once per message (#206): from memory when it is fresh.
    const statuses = await this.portals.all()
    // Once per message, before the first round: neither the portals nor the model change inside
    // a message. Only the portals the owner's own words name may move it up a model: not a
    // follow-up's, a quoted message's or a fallback's.
    const planned = opts.plan === true ? await this.#selectPlan(text, settings, statuses) : null
    const picked =
      planned?.picked ?? (await this.#select(channel, chat, text, opts, settings, at, signal))
    // #141 (low-budget mode) isn't built yet: off.
    const route = routeTurn({
      text,
      settings,
      explicit: opts.model ?? (opts.think === true ? settings.model.escalation : null),
      portals: picked.typed,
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
    // What the last answer's tools did, and what Silas sent outside a turn (#208): before the
    // message that followed them, or this one's.
    const { history, before: noted } = withNotes(
      await this.#memory.recent(channel, chat, turns, at),
      (d) => clockTime(d, profile.timeZone, at),
      (d) => sentStamp(d, at, profile.timeZone),
    )
    const touched = this.#host.registry.plugins.filter(
      (p) => picked.all || picked.ids.includes(p.manifest.id),
    )
    // Today's and the last days' lines from the daily summary (#108), for the touched portals.
    const lines = await this.#daily?.forTurn(
      touched.map((p) => p.manifest.id),
      day,
    )
    // Built once: every round, and a retry, send these same tools and system prompt.
    const input = {
      prompt: this.prompt(settings, picked, statuses),
      settings,
      history,
      message: userTurn(
        text,
        at,
        profile.timeZone,
        opts.quoted,
        opts.late?.sentAt,
        await todayPart(
          { host: this.#host, log: this.#log, masters: this.#masters },
          touched,
          day,
          statuses,
          lines,
        ),
        noted,
        DOORS[channel],
        opts.spoken === true,
        opts.plan === true,
      ),
      image:
        opts.image === undefined
          ? null
          : {
              mediaType: opts.image.mediaType,
              data: Buffer.from(opts.image.data).toString('base64'),
            },
      started: opts.started === true,
      signal,
      onProgress: opts.onProgress ?? null,
      sendPhoto,
      // An old message holds its writes (#86), and so does a plan turn (ADR-0049).
      hold:
        opts.late !== undefined
          ? holdReason(at.getTime() - opts.late.sentAt.getTime())
          : opts.plan === true
            ? planReason()
            : null,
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
    // The router's call is part of the message's cost.
    result = { ...result, usd: result.usd + picked.usd }
    // A turn that stopped before any tool ran isn't counted or remembered. One that stopped
    // later is, with what ran, so asking again doesn't repeat a write that went through. A
    // retry is part of the same turn: counted and remembered once.
    if (!endedEarly(result.stop) || result.ran.length > 0) {
      await this.#memory.countAsk(day, at)
      await this.#memory.remember(
        channel,
        chat,
        text,
        result.text,
        turns,
        at,
        leftForFollowUp(picked, calledPortals(input.prompt.groups, result.tools)),
        result.ran,
      )
      // Only a real signal starts the sticky window: never a sticky turn (it would renew
      // itself) or a model picked in "Try it".
      if (startsSticky(answered, opts.model !== undefined)) {
        await this.#memory.setLastRoute(channel, chat, answered.model, this.#now())
      }
    }
    // Counts, names and portal ids only: the message, the answer and the owner's terms are theirs.
    this.#log.info(
      {
        channel,
        stop: result.stop,
        model: answered.model,
        reason: answered.reason,
        portals: picked.all ? 'all' : picked.ids,
        picked: picked.reason,
        rounds: result.rounds,
        tools: result.tools,
        held: result.held?.length ?? 0,
        usd: result.usd,
        ms: Math.round(performance.now() - t0),
      },
      'assistant answered',
    )
    const late = opts.late
    const left = planned?.left ?? []
    if (left.length > 0) {
      // After chat memory kept the answer: the line is about this request, not the conversation.
      result = { ...result, text: `${result.text}\n\n${leftOutLine(left)}` }
    }
    return {
      ...result,
      ...(left.length === 0 ? {} : { leftOut: left }),
      ...(late === undefined
        ? {}
        : {
            text: `${lateNote(late.sentAt, at, profile.timeZone)}

${result.text}`,
          }),
      model: answered.model,
      reason: answered.reason,
      portals: picked.ids,
      allPortals: picked.all,
      portalReason: picked.reason,
    }
  }

  /**
   * Keeps a note in a chat of what the owner's Save of a plan ran (#975), so the next turn knows
   * what went through and what was left out. `lines` are core's own words, one per item. No AI
   * call. Never throws; the log has the count, never the words.
   */
  async notePlan(channel: Channel, chat: string, lines: readonly string[]): Promise<void> {
    if (lines.length === 0) return
    const text = `the owner pressed Save on your plan: ${lines
      .map((l) => (l.length > PLAN_NOTE_CHARS ? `${l.slice(0, PLAN_NOTE_CHARS - 1)}…` : l))
      .join('; ')}`
    try {
      const turns = this.store.get().limits.memoryTurns
      await this.#memory.note(channel, chat, text, turns, this.#now(), null)
    } catch (err) {
      const error = err instanceof Error ? err.name : typeof err
      this.#log.warn({ channel, items: lines.length, error }, 'could not note what a plan saved')
    }
  }

  /** Forgets a chat's memory (/reset), its last portals with it. */
  async reset(channel: Channel, chat: string): Promise<void> {
    await this.#memory.clear(channel, chat)
  }

  /**
   * Keeps a note of what was just sent to a chat outside a turn (#208), so a follow-up ("turn
   * that off") has it: called where it was sent, once it landed or may have. No AI call. Never
   * throws; the log has the kind and the portal, never the words.
   */
  async noteSent(channel: Channel, chat: string, note: SentNote): Promise<void> {
    const plugins = this.#host.registry.plugins
    const plugin = (id: string) => plugins.find((p) => p.manifest.id === id)?.manifest
    const line = noteLine(note, (id) => plugin(id)?.name ?? id)
    const portal = note.portal !== null && plugin(note.portal) !== undefined ? note.portal : null
    const fields = { channel, kind: note.kind, portal: note.portal }
    try {
      const turns = this.store.get().limits.memoryTurns
      await this.#memory.note(channel, chat, line, turns, this.#now(), portal)
      this.#log.debug({ ...fields, chars: line.length }, 'noted what was sent')
    } catch (err) {
      // The error's name only: a database error can quote the row it was writing.
      const error = err instanceof Error ? err.name : typeof err
      this.#log.warn({ ...fields, error }, 'could not note what was sent')
    }
  }
}
