// The assistant (ADR-0011): what it would be told right now, built from its settings, the owner
// profile and every action core offers, and answering a message with it. The hub's Silas page
// shows the prompt with every portal's tools; a message carries only the tools of the portals it
// touches (select.ts, #140). Where that is every portal, core's own tools and the tools of the
// few portals the turn points at are loaded and the rest are sent deferred, for Claude to find
// by search (ADR-0058). Telegram and the hub's "Try it" box are channels; each chat in a
// channel has its own memory, and the daily limit counts them all. The desktop prompt is a third
// channel (ADR-0049): its turn plans, so every change is held for the owner's Save.
import {
  ActionError,
  type AiImageType,
  type AiModel,
  type May,
  type OwnerProfile,
  type PluginDef,
  type PortalStatus,
} from '@silas/sdk'
import { z } from 'zod'
import type { AiService } from '../ai/service.ts'
import { BRIEF_ASK } from '../coach/brief.ts'
import type { Plan, PlanChat, PlanEdit, Plans } from '../confirm/plan.ts'
import type { Consent } from '../consent/consent.ts'
import type { ConsentDestination } from '../consent/grid.ts'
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
  wholeLimits,
} from '../masters/masters.ts'
import { GENERAL } from '../memory/fact.ts'
import { recall, type Recall, type RecallSummary } from '../memory/recall.ts'
import type { MemoryStore } from '../memory/store.ts'
import type { PluginHost } from '../plugins/host.ts'
import { PortalStatuses } from '../plugins/status.ts'
import { clockTime, dayKey } from '../time.ts'
import type { AlbumSender, PhotoSender } from './chat-photo.ts'
import { everydayCut } from './budget.ts'
import { deferQueries, looksLikePattern, searches } from './query-load.ts'
import { endedEarly, runTurn, type HeldCall, type TurnResult } from './loop.ts'
import type { ChatMemory } from './memory.ts'
import { noteLine, withNotes, type SentNote } from './notes.ts'
import { MEMORY_HOLD } from './outside.ts'
import { TurnWatch, type ProgressListener } from './progress.ts'
import {
  ASSISTANT_PLUGIN,
  buildSystem,
  coreRules,
  holdReason,
  isAttached,
  MAX_STRICT_TOOLS,
  lateNote,
  offeredTools,
  PLAN_EDIT_ACTION,
  planPart,
  planReason,
  secondReason,
  sentStamp,
  sentTools,
  TOOL_SEARCH_ON,
  toolGroups,
  userTurn,
  withStatuses,
  type ClassOff,
  type GroupTool,
  type SentTool,
  type ToolGroup,
} from './prompt.ts'
import { routeTurn, shouldRetry, startsSticky, type Route, type RouteReason } from './route.ts'
import {
  aiRouter,
  hasExactTerm,
  leftForFollowUp,
  MAX_PORTALS,
  planFocus,
  planPortals,
  PortalTermsCache,
  RECENT_MS,
  touchedPortals,
  words,
  type PortalInfo,
  type Selection,
  type SelectReason,
} from './select.ts'
import type { AssistantSettings } from './settings.ts'
import type { AssistantStore } from './store.ts'
import { CORRECTION_MS, correctionOf, turnMarks, type NewMark, type TurnMarks } from './marks.ts'
import { inputGist, type NewTurn, type TurnHistory } from './turns.ts'

/**
 * How a prompt's tools go (ADR-0058), as counts and portal ids: for the turn's log line and the
 * hub's Silas page. Never a tool's input or a message.
 */
export interface ToolCounts {
  /** Silas's tools whose definitions Claude sees from the start. */
  loaded: number
  /** Those sent deferred, for Claude to find by search; with the fallback, those left out. */
  deferred: number
  /**
   * The portals they belong to, by id, in the list's order: a loaded portal past its everyday
   * tools too (ADR-0085).
   */
  deferredPortals: string[]
  /**
   * `search`: deferred beside the search tool. `reads-only`: the fallback, their portals carry
   * read tools only. Null when every tool is loaded.
   */
  how: 'search' | 'reads-only' | null
}

export interface AssistantPrompt {
  /** The groups whose tools are sent. */
  groups: ToolGroup[]
  /** The system prompt exactly as it is sent. */
  system: string
  /**
   * The tool definitions exactly as they are sent, in order: Silas's own, and after them the
   * API's search tool when some of them are deferred (ADR-0058).
   */
  tools: SentTool[]
  counts: ToolCounts
}

/** What these groups and the list sent for them come to (ADR-0058). */
export function toolCounts(groups: readonly ToolGroup[], tools: readonly SentTool[]): ToolCounts {
  const later = tools.filter((t) => 'defer_loading' in t && t.defer_loading).length
  const leftOut = groups.reduce((n, g) => n + (g.writesOff?.length ?? 0), 0)
  return {
    // The search tool is the API's, not one of Silas's: it is in neither count.
    loaded: tools.length - later - (later > 0 ? 1 : 0),
    deferred: later + leftOut,
    deferredPortals: groups
      .filter(
        (g) =>
          g.writesOff !== undefined ||
          (g.deferred === true && offeredTools([g]).length > 0) ||
          (g.more?.length ?? 0) > 0,
      )
      .map((g) => g.key),
    how: later > 0 ? 'search' : leftOut > 0 ? 'reads-only' : null,
  }
}

export interface AssistantView extends AssistantPrompt {
  settings: AssistantSettings
  updatedAt: string | null
  /** The built-in rules as the prompt states them (a line drops out while its tool is off). */
  coreRules: string[]
  /** How a message reaches Claude, shown with the time now and a placeholder. */
  userTurn: string
  /** The last `<memory>` block a message carried (#153); null when none since core started. */
  recall: LastRecall | null
}

/** The last `<memory>` block a message carried (#153), for the hub's Silas page. */
export interface LastRecall {
  block: string
  at: string
  ids: string[]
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
  /** The daily questions limit answered this turn, with no AI (#1439: a door may add its tail). */
  limited?: true
  /**
   * A turn that plans (ADR-0050): the chat's waiting plan as it stands after the turn, null when
   * none waits; absent for a turn that held nothing by plan.
   */
  plan?: Plan | null
  /** The plan that waited when the turn began, for a door that shows it in a message. */
  planWas?: Pick<Plan, 'id' | 'msg'> | null
  /**
   * The chat's memory held a turn that read outside text when this one ran, or a first try that
   * a retry replaced read some (#306): the answer may repeat those words, so a door never counts
   * it as Silas's own clean answer.
   */
  afterOutside?: true
  /** The turn's row in the turns' record (ADR-0065); absent when none was kept. */
  turn?: number
  /**
   * The facts recalled into the message (#153), by id, with counts: never their text. Absent
   * when the assistant has no memory or recall is off.
   */
  recalled?: RecallSummary
}

/**
 * The chats' open plans as a turn uses them (confirm/plan.ts): the list that waits, what a turn
 * held joining it, and Silas's own change to it.
 */
export interface PlanBook {
  open: (chat: PlanChat) => Promise<Plan | null>
  add: (
    chat: PlanChat,
    held: readonly HeldCall[],
    opts?: { ran?: readonly HeldCall[] },
  ) => Promise<{ plan: Plan | null; skipped: number }>
  edit: (chat: PlanChat, input: PlanEdit) => Promise<unknown>
  /** What a call comes to as a turn holds it (#1352): refused, or what Silas is told of it. */
  held?: Plans['held']
}

/** What a plan turn's answer ends with when its list was full (100 items). */
export const fullLine = (skipped: number): string =>
  `The list is full, so ${String(skipped)} more ${skipped === 1 ? 'change was' : 'changes were'} not added. Save or shorten it first.`

/** Where a message came from: a Telegram chat, the hub's "Try it" box, or the desktop prompt. */
export type Channel = 'telegram' | 'hub' | 'desktop'

/** One line of a chat as its door shows it: who said it, when, and the words. */
export interface ThreadEntry {
  /** `core`: a note that the owner saved or cancelled a plan. */
  who: 'owner' | 'silas' | 'core'
  at: string
  text: string
}

/** Each channel's door as its user turn names it (#144); the system prompt never does. */
export const DOORS: Readonly<Record<Channel, string>> = {
  telegram: 'Telegram',
  hub: 'the hub',
  desktop: 'the desktop',
}

/** What a plan turn's answer ends with when it could not carry every portal (#975). */
export const leftOutLine = (names: readonly string[]): string =>
  `Not on this plan's list of portals: ${names.join(', ')}. Name one in your message to include it.`

/**
 * What an answer ends with when it names a portal whose tools the message didn't carry (#1116):
 * core's words, so the owner knows to name it, rather than Silas's guess that it is unavailable.
 */
export const notAttachedLine = (names: readonly string[]): string => {
  const one = names.length === 1
  return `Not on this message: the tools of ${names.join(', ')}. Name ${one ? 'it' : 'them'} in your message to include ${one ? 'it' : 'them'}.`
}

/** An answer that says it couldn't reach something (#1116): "not available", "can't access". */
const CANT =
  /\b(?:not available|unavailable|can['’]?t|cannot|couldn['’]?t|unable|don['’]?t have|no access|not attached|isn['’]?t (?:on|attached|available|here))\b/i

/** How much of a saved plan's line chat memory keeps per item. */
const PLAN_NOTE_CHARS = 300
/** What a chat's note of a saved or cancelled plan starts with; the items follow. */
export const PLAN_SAVED_HEAD = 'the owner pressed Save on your plan: '
export const PLAN_CANCELLED_HEAD =
  'the owner pressed Cancel on your plan, so nothing on it was saved: '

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
  /**
   * Silas's memory (#153): each message carries the facts recall picks for it, in its user turn.
   * Its `list` keeps only the classes the policy lets go to the AI. Without it nothing is recalled.
   */
  facts?: Pick<MemoryStore, 'list'>
  /** The record of every turn (ADR-0065); without it no turn is kept. */
  turns?: TurnHistory
  /** Marks on turns that look wrong (#1201), with no AI; without it none are made. */
  marks?: TurnMarks
  /** The chats' open plans (ADR-0050); without them a plan turn's held calls are only returned. */
  plans?: PlanBook
  host: PluginHost
  ai: AiService
  log: Logger
  profile: () => OwnerProfile
  /** Refreshes a portal's terms after it emits "<id>.updated"; without it they load once. */
  bus?: EventBus
  now?: () => Date
  /**
   * Whether tools may be deferred behind the API's tool search (ADR-0058). Core never passes
   * it: the switch is `TOOL_SEARCH_ON` in prompt.ts. A test passes false to run the fallback.
   */
  toolSearch?: boolean
  /**
   * The owner's consent by class (#112): a tool whose result carries a class kept from the AI,
   * or from a Telegram turn's door, isn't offered, and each turn runs on its door so recall and
   * the per-row readers keep to it. A portal with such a class sends neither its goals nor which
   * of them are met. A photo the owner sends goes to the model only while `media` may go to the
   * AI. Without it every tool is offered, as before #112.
   */
  consent?: Pick<Consent, 'forTool' | 'forPortal' | 'onTurn' | 'inTurn' | 'allows'>
}

/** The chat door a channel's answers rest on outside the hub PC (#112): Telegram's only. */
export const consentDoor = (channel: Channel): ConsentDestination | null =>
  channel === 'telegram' ? 'telegram' : null

/**
 * What the model reads in place of a photo the owner keeps from the AI (#112, `media`): that one
 * came, so Silas can say why it can't see it instead of guessing.
 */
export const PHOTO_KEPT_LINE =
  "[A photo came with this message. The owner's settings keep photos from the AI, so you can't see it: say so if the message needs it.]"

/**
 * What the owner reads when a turn's changes went through but core couldn't note them after
 * (chat memory, the plan): with no Try again, which would run them a second time.
 */
export const NOT_NOTED_LINE =
  'Your change went through, but I could not note it down. Check it before you ask again.'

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
  /** The desktop prompt's running turn (#1070): its tools' portals' names, and nothing else. */
  readonly planTurn = new TurnWatch()
  readonly #memory: ChatMemory
  readonly #turns: TurnHistory | undefined
  readonly #marks: TurnMarks | undefined
  readonly #host: PluginHost
  readonly #ai: AiService
  readonly #log: Logger
  readonly #profile: () => OwnerProfile
  readonly #now: () => Date
  readonly #terms: PortalTermsCache
  readonly #masters: MasterStore
  readonly #daily: DailySummary | undefined
  readonly #plans: PlanBook | undefined
  readonly #toolSearch: boolean
  readonly #facts: Pick<MemoryStore, 'list'> | undefined
  readonly #consent: AssistantDeps['consent']
  /** What a call comes to as a turn holds it (#1352); none without plans. */
  readonly #heldWords: NonNullable<PlanBook['held']> | null
  /** The last `<memory>` block sent (#153), for the hub; kept in memory only. */
  #lastRecall: LastRecall | null = null

  constructor(deps: AssistantDeps) {
    this.#consent = deps.consent
    this.#toolSearch = deps.toolSearch ?? TOOL_SEARCH_ON
    this.#facts = deps.facts
    this.#plans = deps.plans
    const plans = deps.plans
    const held = plans?.held
    this.#heldWords =
      plans === undefined || held === undefined
        ? null
        : (action, input) => held.call(plans, action, input)
    this.store = deps.store
    this.#memory = deps.memory
    this.#turns = deps.turns
    this.#marks = deps.marks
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

  /**
   * The tool groups for these settings. The tool that changes a waiting list is only in a plan
   * turn's (`plan`, ADR-0050): no other turn offers or names it. A tool whose result carries a
   * class the owner keeps from the AI, or from the turn's `door`, is kept back (#112).
   */
  #groups(
    settings: AssistantSettings,
    plan = false,
    door: ConsentDestination | null = null,
  ): ToolGroup[] {
    const groups = toolGroups({
      plugins: this.#host.registry.plugins,
      actions: this.#host.actions(),
      settings,
      masters: this.#masters,
    })
    const own = plan
      ? groups
      : groups.map((g) =>
          g.key === ASSISTANT_PLUGIN
            ? { ...g, tools: g.tools.filter((t) => t.action !== PLAN_EDIT_ACTION) }
            : g,
        )
    return this.#consented(own, door)
  }

  /**
   * Each group without its tools whose result carries a class the owner keeps from the AI, or
   * from `door` (#112): they go to `classOff`, never offered, and a call of one is refused.
   */
  #consented(groups: ToolGroup[], door: ConsentDestination | null): ToolGroup[] {
    const consent = this.#consent
    if (consent === undefined) return groups
    const to: ConsentDestination[] = door === null ? ['ai'] : ['ai', door]
    return groups.map((g) => {
      const off = g.tools.flatMap((t): ClassOff[] => {
        const refusal = consent.forTool(t.action, to)
        return refusal === null ? [] : [{ tool: t.tool, action: t.action, ...refusal }]
      })
      if (off.length === 0) return g
      const kept = new Set(off.map((o) => o.tool))
      return { ...g, tools: g.tools.filter((t) => !kept.has(t.tool)), classOff: off }
    })
  }

  /**
   * Whether a portal's own data stays out of a turn on `door` (#112): its goals and which of them
   * are met, as its daily line does, while any of its classes is kept from the AI or that door.
   */
  #keptBack(id: string, door: ConsentDestination | null): boolean {
    const consent = this.#consent
    if (consent === undefined) return false
    return consent.forPortal(id, door === null ? ['ai'] : ['ai', door]) !== null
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
    const tool = this.#groups(this.store.get(), true)
      .flatMap((g) => g.tools)
      .find((t) => t.action === action)
    return tool?.may ?? 'never'
  }

  /** A tool that changes something: a plan turn carries it for every portal (#995). */
  #writes(t: GroupTool): boolean {
    return this.#host.action(t.action)?.contract.mutates ?? false
  }

  /**
   * The portals that read an outside service and so know about things (a store's products,
   * imported contacts): their terms hint at them, never name them alone (#1184), in what the
   * owner typed, in the message they replied to and in a desktop prompt.
   */
  #weak(): ReadonlySet<string> {
    return new Set(
      this.#host.registry.plugins
        .filter((p) => p.actions.some((a) => a.contract.outside === true))
        .map((p) => p.manifest.id),
    )
  }

  /**
   * A plan turn's portal the message doesn't name (#995): its write tools only, among them a
   * write whose contract also lists (`reads`, #989); its reads are marked off for the prompt.
   */
  #writesOnly(g: ToolGroup): ToolGroup {
    const tools = g.tools.filter((t) => this.#writes(t))
    if (tools.length === g.tools.length) return g
    const off = g.tools.some((t) => t.on && !this.#writes(t))
    return { ...g, tools, ...(off ? { readsOff: true } : {}) }
  }

  /**
   * The fallback's portal (ADR-0058, where tool search can't be sent): its read tools only. The
   * tools left out are kept by name (`writesOff`), so a call of one is refused with the words
   * that a change here needs the portal named.
   */
  #readsOnly(g: ToolGroup): ToolGroup {
    const cut = g.tools.filter((t) => t.on && this.#writes(t))
    if (cut.length === 0) return g
    return {
      ...g,
      tools: g.tools.filter((t) => !cut.includes(t)),
      writesOff: cut.map((t) => t.tool),
    }
  }

  /**
   * The portals whose tools a turn that would send every portal doesn't load (ADR-0058): all but
   * the few it points at (`kept`). None while no more than MAX_PORTALS carry tools. The API wants
   * one tool loaded beside the search tool, so with none of core's own on and nothing kept, the
   * first portal stays loaded.
   */
  /**
   * Whether a turn that picked some portals sends the rest deferred (#1184): a plain selection
   * that isn't every portal or a plan turn's, where tool search is on.
   */
  #reaches(picked: Selection | null): boolean {
    return picked !== null && !picked.all && picked.reason !== 'plan' && this.#toolSearch
  }

  /**
   * Every portal with tools but the picked ones (#1184), to send deferred. One stays loaded when
   * nothing else would be: the search tool needs a loaded tool beside it.
   */
  #others(groups: readonly ToolGroup[], picked: readonly string[]): ReadonlySet<string> {
    const carried = groups.filter((g) => offeredTools([g]).length > 0)
    const rest = carried.filter((g) => g.key !== ASSISTANT_PLUGIN && !picked.includes(g.key))
    return new Set((rest.length < carried.length ? rest : rest.slice(1)).map((g) => g.key))
  }

  #beyond(
    groups: readonly ToolGroup[],
    attached: ReadonlySet<string> | null,
    kept: readonly string[],
  ): ReadonlySet<string> {
    const carried = groups.filter(
      (g) => isAttached(g.key, attached) && offeredTools([g]).length > 0,
    )
    const portals = carried.filter((g) => g.key !== ASSISTANT_PLUGIN)
    if (portals.length <= MAX_PORTALS) return new Set()
    const keep = new Set(kept.slice(0, MAX_PORTALS))
    const rest = portals.filter((g) => !keep.has(g.key))
    return new Set((rest.length < carried.length ? rest : rest.slice(1)).map((g) => g.key))
  }

  /**
   * The masters of the attached portals (all when `attached` is null), rendered from their
   * charters and the owner's values in the plugins' order, and fitted to the per-turn limits;
   * `whole` (the portals a plan turn names, #995) fits each to the whole turn's limit. A portal
   * the owner keeps from the AI or the turn's `door` names no goals (#112).
   */
  #masterTexts(
    groups: readonly ToolGroup[],
    attached: ReadonlySet<string> | null,
    whole = false,
    door: ConsentDestination | null = null,
  ): string[] {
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
        // Its goals are its data too: with no wants to read, none is named.
        master: this.#keptBack(p.manifest.id, door) ? { ...master, wants: z.object({}) } : master,
        values: this.#masters.values(p.manifest.id),
        asks: asks.get(p.manifest.id) ?? [],
      })
      return text === '' ? [] : [{ id: p.manifest.id, text }]
    })
    const limits = whole
      ? wholeLimits(MASTERS_CHARS, parts.length)
      : { one: ONE_MASTER_CHARS, total: MASTERS_CHARS }
    return fit(parts, limits, this.#log, 'master text')
  }

  /** The running portals with a master that a selection loads (all when `attached` is null). */
  #mastered(attached: ReadonlySet<string> | null): PluginDef[] {
    return this.#host.registry.plugins.filter(
      (p) => p.manifest.master !== undefined && (attached === null || attached.has(p.manifest.id)),
    )
  }

  /**
   * The prompt and tools for these settings, as of now: every portal's tools, or only the
   * `picked` portals' and core's own (#140). A plan turn whose message names portals (#995)
   * carries their tools and masters, and only the write tools of the other portals it picked. A
   * portal that needs setup (`statuses`, #206) offers no tools, and the prompt names its step
   * instead; none given: every portal is ready. For the same settings, portals, named portals and
   * setup states, the tools and the system prompt are the same byte for byte, so consecutive
   * messages read the cache.
   *
   * A turn that would send every portal (no selection, one that is `all`, or a plan turn) keeps
   * the tools of the few portals it points at loaded (`picked.kept`) and sends every other
   * portal's deferred, beside the API's search tool (ADR-0058); where tool search is off, those
   * portals send their read tools only. A message that names its portals sends what it always
   * did. Where tool search is on, a portal the turn loads that offers more than
   * PORTAL_LOADED_TOOLS loads its everyday tools in full and sends the rest deferred (ADR-0085),
   * and where a turn sends the search anyway, core's four query tools go deferred too unless the
   * message looks like a pattern question (`patterns`, #107).
   */
  prompt(
    settings: AssistantSettings = this.store.get(),
    picked: Selection | null = null,
    statuses: ReadonlyMap<string, PortalStatus> = new Map(),
    /** A plan turn (ADR-0050): it alone carries the tool that changes the waiting list. */
    plan = false,
    /** The turn's chat door (#112): its answer goes there, so its tools keep to that door too. */
    door: ConsentDestination | null = null,
    /** The message looks like a pattern question (#107, `looksLikePattern`): the query tools load. */
    patterns = false,
  ): AssistantPrompt {
    // A turn that loads only some portals sends every other one deferred (#1184): nothing is ever
    // out of reach. Where tool search is off it carries its picked portals only, as before.
    const reach = this.#reaches(picked)
    const attached = picked === null || picked.all || reach ? null : new Set(picked.ids)
    const focus = planFocus(picked)
    const ready = withStatuses(this.#groups(settings, plan, door), statuses)
    const carried = (g: ToolGroup): ToolGroup =>
      focus === null ||
      g.key === ASSISTANT_PLUGIN ||
      focus.has(g.key) ||
      !isAttached(g.key, attached)
        ? g
        : this.#writesOnly(g)
    const wide = picked === null || picked.all || picked.reason === 'plan'
    const beyond = reach
      ? this.#others(ready.map(carried), picked?.ids ?? [])
      : wide
        ? this.#beyond(ready.map(carried), attached, picked?.kept ?? [])
        : new Set<string>()
    // A loaded portal past PORTAL_LOADED_TOOLS sends the rest of its tools deferred (ADR-0085),
    // only where the turn can search: in the fallback it loads whole, as before.
    const loaded = (g: ToolGroup): ToolGroup => (this.#toolSearch ? everydayCut(g) : g)
    const sent = ready.map((g) =>
      !beyond.has(g.key)
        ? loaded(carried(g))
        : this.#toolSearch
          ? { ...carried(g), deferred: true }
          : this.#readsOnly(g),
    )
    // Core's query tools (#107) ride with the search where the turn sends it anyway, unless the
    // message looks like a pattern question: a turn with no search loads them whole.
    const all =
      patterns || !searches(sent.filter((g) => isAttached(g.key, attached)))
        ? sent
        : sent.map((g) => (g.key === ASSISTANT_PLUGIN ? deferQueries(g) : g))
    // In the picked order: the plugins' own, but for a plan turn that puts the named ones first
    // (only while tools are sent strict, `planPortals`).
    // A reaching turn's deferred portals come after its picked ones.
    const at = (key: string) => {
      const i = picked === null || picked.all ? -1 : picked.ids.indexOf(key)
      return reach && i < 0 ? MAX_PORTALS : i
    }
    const groups = all
      .filter((g) => isAttached(g.key, attached))
      .map((g, i) => ({ g, i, k: g.key === ASSISTANT_PLUGIN ? Infinity : at(g.key) }))
      .sort((a, b) => a.k - b.k || a.i - b.i)
      .map(({ g }) => g)
    const tools = sentTools(groups, (name) => this.#host.action(name))
    return {
      groups,
      system: buildSystem(
        all,
        settings,
        this.#profile(),
        attached,
        this.#masterTexts(
          all,
          focus ?? (reach ? new Set(picked?.ids) : attached),
          focus !== null,
          door,
        ),
      ),
      tools,
      counts: toolCounts(groups, tools),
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
      recall: this.#lastRecall,
    }
  }

  /**
   * The facts for one message (#153, memory/recall.ts): the touched portals' and the pinned ones,
   * within the `memoryTokens` budget; null with no memory, with recall off, or when the read
   * failed (the turn goes on without them, and the log has the error's name only).
   */
  async #recall(
    portals: readonly string[],
    text: string,
    settings: AssistantSettings,
    at: Date,
    timeZone: string,
  ): Promise<Recall | null> {
    const budget = settings.limits.memoryTokens
    if (this.#facts === undefined || budget === 0) return null
    const names = new Map(this.#host.registry.plugins.map((p) => [p.manifest.id, p.manifest.name]))
    try {
      return await recall(
        { portals, words: text, budget },
        {
          store: this.#facts,
          now: at,
          timeZone,
          name: (id) => (id === GENERAL ? 'General' : (names.get(id) ?? id)),
        },
      )
    } catch (err) {
      const error = err instanceof Error ? err.name : typeof err
      this.#log.warn({ error }, 'could not recall facts; the message goes without them')
      return null
    }
  }

  /**
   * The portals a message touches (select.ts): named in it or in the message it replies to, the
   * portal that sent the message it replies to (with whatever it names), left
   * by the chat's last turn under RECENT_MS ago (with those of the portals that sent something
   * since, #208), or picked by the router. Once per message.
   */
  async #select(
    channel: Channel,
    chat: string,
    text: string,
    opts: { quoted?: string; attached?: string; think?: boolean },
    settings: AssistantSettings,
    at: Date,
    signal: AbortSignal,
  ): Promise<Selection> {
    const portals = portalsOf(this.#groups(settings), this.#host.registry.plugins)
    // What core attached (a proposal) names portals as a quote does.
    const earlier = [opts.attached, opts.quoted].filter((s) => s !== undefined)
    const quoted = earlier.length === 0 ? undefined : earlier.join('\n')
    const said = quoted === undefined ? text : `${quoted}\n${text}`
    // The portal that sent the quoted message (an alert, a portal's reply) keeps it, whatever the
    // words name.
    const quotedFrom =
      opts.quoted === undefined ? [] : await this.#memory.quotedFrom(channel, chat, opts.quoted, at)
    return await touchedPortals({
      text,
      ...(quoted === undefined ? {} : { quoted }),
      quotedFrom,
      portals,
      terms: await this.#terms.get(),
      weak: this.#weak(),
      recent: await this.#memory.followUp(channel, chat, at, RECENT_MS),
      think: opts.think === true,
      // #141 (low-budget mode) isn't built yet: off.
      lowBudget: false,
      router: aiRouter({ ai: this.#ai, log: this.#log, text: said, signal }),
    })
  }

  /**
   * The portals of a plan turn (#975, select.ts `planPortals`): every portal that is on, set up
   * and has a tool that changes something; no router call. Those the message names carry every
   * tool, and the rest only their writes (#995). `left` are the names of those it could not
   * carry. `recent` is what the chat's last turn left: with the named ones, the portals whose
   * tools stay loaded (ADR-0058).
   */
  async #selectPlan(
    text: string,
    settings: AssistantSettings,
    statuses: ReadonlyMap<string, PortalStatus>,
    recent: readonly string[] | null,
  ): Promise<{ picked: Selection; left: string[] }> {
    const groups = withStatuses(this.#groups(settings, true), statuses)
    const writes = (g: ToolGroup) =>
      g.setup === undefined && g.tools.some((t) => t.on && this.#writes(t))
    const offered = new Map(groups.map((g) => [g.key, offeredTools([g])]))
    const portals = portalsOf(groups.filter(writes), this.#host.registry.plugins).map((p) => ({
      ...p,
      tools: offered.get(p.id)?.length ?? 0,
      writes: offered.get(p.id)?.filter((t) => this.#writes(t)).length ?? 0,
    }))
    const { picked, left } = planPortals({
      text,
      recent,
      portals,
      terms: await this.#terms.get(),
      weak: this.#weak(),
      ownTools: offered.get(ASSISTANT_PLUGIN)?.length ?? 0,
      strictTools: MAX_STRICT_TOOLS,
    })
    const name = new Map(portals.map((p) => [p.id, p.name]))
    return { picked, left: left.map((id) => name.get(id) ?? id) }
  }

  /**
   * Answers one message: the daily limit first, then the tool loop over this chat's memory, and
   * the question and answer remembered. `sendPhoto` takes tools' chat photos to the chat
   * (Telegram), and `sendAlbum` several of one result as one album (#1035); without
   * `sendPhoto`, Claude is told there's no chat to send them to.
   *
   * `signal` cancels the turn and carries why: abort it with `AbortSignal.timeout()` for a
   * deadline, or with any other reason (core stopping). A cancelled turn doesn't throw: it
   * answers with why it stopped and what its tools already did (`stop` is `deadline` or
   * `cancelled`). A cap or an AI error after a tool ran answers the same way; an AI error
   * before any tool ran is thrown as it is (an ActionError has a message for the owner). A
   * turn whose changes went through and then couldn't be noted throws `not_noted`
   * (NOT_NOTED_LINE), an ActionError, so no door offers to run it again.
   */
  async ask(
    channel: Channel,
    chat: string,
    text: string,
    signal: AbortSignal,
    opts: {
      sendPhoto?: PhotoSender
      sendAlbum?: AlbumSender
      /**
       * The words of the earlier message the owner replied to (Telegram, #196). Context for this
       * turn only: chat memory keeps just what the owner typed.
       */
      quoted?: string
      /**
       * What core attaches for the message to answer (a proposal after its Edit press, #148):
       * context for this turn only, like `quoted`, but core's own, so never outside text (#306).
       */
      attached?: string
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
       * The message carries text the owner didn't type (#306: a voice note's words, a quote, a
       * forwarded message), already wrapped by the door: every change is held for Run.
       */
      outside?: boolean
      /**
       * A plan turn (ADR-0049, #975): every call of an action that changes something is held
       * (`held`), whatever `may` says, and reads run. It carries the write tools of every portal
       * with one, and no router call picks them. A message that names some of them (#995) carries
       * their read tools, day lines and masters, in full, and nothing more of the rest; one that
       * names none carries all of it, fitted to the limits. What it holds joins the chat's
       * waiting plan (ADR-0050), which comes back in `plan`.
       *
       * `'second'` (a plain Telegram message, ADR-0050, ADR-0056): a plan turn while the chat has
       * a plan waiting; else the turn runs as ever, and so does each later change of the same
       * action on what the message names. Any other later change is held and opens a plan that
       * shows what ran as done.
       */
      plan?: boolean | 'second'
    } = {},
  ): Promise<AskResult> {
    // The turn runs on its door (#112): recall, the memory tool and the days tool keep to it too.
    const door = consentDoor(channel)
    const consent = this.#consent
    if (consent !== undefined && !consent.inTurn(door)) {
      return await consent.onTurn(door, () => this.ask(channel, chat, text, signal, opts))
    }
    const settings = this.store.get()
    // A change made with `cli masters` reaches a running core here.
    await this.#masters.refresh()
    const profile = this.#profile()
    const at = this.#now()
    const day = dayKey(at, profile.timeZone)
    const t0 = performance.now()
    /** What every row of this turn's record starts with (ADR-0065). */
    const kept = {
      channel,
      chat,
      startedAt: at.toISOString(),
      day,
      asked: text,
      started: opts.started === true,
      late: opts.late !== undefined,
    }
    // The owner's "no" or near repeat marks the chat's last turn (#1201), before the daily limit.
    // A turn Silas started carries core's words, not the owner's: it corrects nothing.
    if (opts.started !== true) {
      await this.#markCorrection(channel, chat, text, opts.late?.sentAt ?? at, at)
    }
    const cap = settings.limits.asksPerDay
    if ((await this.#memory.asked(day)) >= cap) {
      const limited: AskResult = {
        text: `Daily limit of ${String(cap)} questions reached. Resets at midnight.`,
        limited: true,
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
      const turn = await this.#keepTurn({
        ...kept,
        answer: limited.text,
        stop: limited.stop,
        outside: opts.outside === true,
        afterOutside: false,
        portals: [],
        models: [],
        rounds: 0,
        usd: 0,
        ms: Math.round(performance.now() - t0),
      })
      return turn === null ? limited : { ...limited, turn }
    }
    const turns = settings.limits.memoryTurns
    // Each portal's state, once per message (#206): from memory when it is fresh.
    const statuses = await this.portals.all()
    // Once per message, before the first round: neither the portals nor the model change inside
    // a message. Only the portals the owner's own words name may move it up a model: not a
    // follow-up's, a quoted message's or a fallback's.
    // The chat's waiting plan (ADR-0050), read once: a plan turn shows it to Silas.
    const book =
      opts.late === undefined && opts.plan !== undefined && opts.plan !== false
        ? this.#plans
        : undefined
    const planChat: PlanChat = { channel, chat }
    const waiting = book === undefined ? null : await book.open(planChat)
    const planning =
      opts.late === undefined &&
      (opts.plan === true || (opts.plan === 'second' && waiting !== null))
    const second = book !== undefined && opts.plan === 'second' && !planning
    const planned = planning
      ? await this.#selectPlan(
          text,
          settings,
          statuses,
          await this.#memory.followUp(channel, chat, at, RECENT_MS),
        )
      : null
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
    const deps = {
      ai: this.#ai,
      host: this.#host,
      log: this.#log,
      ...(consent === undefined ? {} : { consent }),
    }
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
    const album = opts.sendAlbum
    const sendAlbum: AlbumSender | null =
      send === undefined || album === undefined
        ? null
        : async (photos) => {
            sent.photo = true
            await album(photos)
          }
    // The chat's memory has a turn that read text the owner didn't type (#306) from under
    // RECENT_MS ago (ADR-0061): this turn runs at once only the changes its own words name, as
    // ADR-0056 has it for a later change. Later than that, a typed message is a typed message.
    // Timed from the outside turn's start, so the window adds the longest a turn may run: the owner
    // always has the full ten minutes after its answer.
    const afterOutside = await this.#memory.holdsOutside(
      channel,
      chat,
      at,
      RECENT_MS + settings.limits.turnSeconds * 1000,
    )
    // What the last answer's tools did, and what Silas sent outside a turn (#208): before the
    // message that followed them, or this one's.
    const { history, before: noted } = withNotes(
      await this.#memory.recent(channel, chat, turns, at),
      (d) => clockTime(d, profile.timeZone, at),
      (d) => sentStamp(d, at, profile.timeZone),
    )
    // A plan turn that names portals (#995): only theirs, each whole.
    const focus = planFocus(picked)
    const touched = this.#host.registry.plugins.filter((p) =>
      focus === null ? picked.all || picked.ids.includes(p.manifest.id) : focus.has(p.manifest.id),
    )
    // Today's and the last days' lines from the daily summary (#108), for the touched portals.
    const lines = await this.#daily?.forTurn(
      touched.map((p) => p.manifest.id),
      day,
    )
    // A portal kept from the AI or this door (#112) brings only why it isn't working, if it isn't:
    // the daily summary keeps its lines back, and with no hooks it says none of its goals met.
    const today = await todayPart(
      { host: this.#host, log: this.#log, masters: this.#masters },
      touched.map((p) => (this.#keptBack(p.manifest.id, door) ? { ...p, knows: null } : p)),
      day,
      statuses,
      lines,
      focus !== null,
    )
    // Silas's memory (#153): the facts of the same portals, in the user turn right after its date
    // line and never in the system prompt, so the cached prefix holds. Chat memory keeps only the
    // raw message, so old blocks never pile up in the history.
    const recalled = await this.#recall(
      touched.map((p) => p.manifest.id),
      text,
      settings,
      at,
      profile.timeZone,
    )
    if (recalled?.block != null) {
      this.#lastRecall = { block: recalled.block, at: at.toISOString(), ids: recalled.summary.ids }
    }
    const block = recalled?.block ?? null
    // A photo goes to the model only while the owner lets media go to the AI (#112); else one
    // plain line says one came. The log names the class, never the photo or its caption.
    const photoKept =
      opts.image !== undefined && consent !== undefined && !consent.allows('media', 'ai')
    if (photoKept) {
      this.#log.info(
        { class: 'media', destination: 'ai' },
        'a photo was kept from the AI: the owner keeps media from it',
      )
    }
    const image = photoKept ? undefined : opts.image
    // Built once: every round, and a retry, send these same tools and system prompt.
    const input = {
      prompt: this.prompt(settings, picked, statuses, planning, door, looksLikePattern(text)),
      // Where its tools' results go (#112): checked again as each call runs.
      doors: door === null ? (['ai'] as const) : (['ai', door] as const),
      settings,
      history,
      message: userTurn(
        photoKept ? `${PHOTO_KEPT_LINE}\n${text}` : text,
        at,
        profile.timeZone,
        opts.quoted,
        opts.late?.sentAt,
        block === null ? today : today === null ? block : `${block}\n${today}`,
        noted,
        DOORS[channel],
        opts.spoken === true,
        planning ? planPart(waiting) : null,
        opts.attached,
      ),
      image:
        image === undefined
          ? null
          : {
              mediaType: image.mediaType,
              data: Buffer.from(image.data).toString('base64'),
            },
      started: opts.started === true,
      outside: opts.outside === true,
      signal,
      onProgress: opts.onProgress ?? null,
      sendPhoto,
      sendAlbum,
      // An old message holds its writes (#86), and so does a plan turn (ADR-0049).
      hold:
        opts.late !== undefined
          ? holdReason(at.getTime() - opts.late.sentAt.getTime())
          : planning
            ? planReason()
            : null,
      // A plain Telegram message runs its first change, and each later one of the same action on
      // what its words name; it holds the rest (ADR-0050, ADR-0056). The count and the actions
      // that ran are shared with a retry, so the second try runs no more than the first could have.
      // After an outside turn in the chat's memory (#306) the first change must be named too, on
      // every door; a turn Silas started has no words of the owner's, so it names nothing.
      holdAfter: afterOutside
        ? {
            left: 1,
            reason: MEMORY_HOLD,
            text: opts.started === true ? '' : text,
            ran: new Set<string>(),
            named: true,
          }
        : second
          ? { left: 1, reason: secondReason(), text, ran: new Set<string>() }
          : null,
      // A held call of core's own that can't be saved is refused at the call, and one held is
      // told in core's words (#1352).
      holding: this.#heldWords,
      // Silas's change to the waiting list is answered here, for this chat only.
      inTurn:
        planning && book !== undefined
          ? new Map([[PLAN_EDIT_ACTION, (i: unknown) => book.edit(planChat, i as PlanEdit)]])
          : null,
    }
    /** The models each try ran on, in order (ADR-0065). */
    const models: AiModel[] = [route.model]
    const facts = {
      ...kept,
      afterOutside,
      portals: picked.all ? null : [...picked.ids],
      picked: picked.reason,
      route: route.reason,
    }
    let result: TurnResult
    try {
      result = await runTurn(deps, { ...input, model: route.model })
    } catch (err) {
      // An AI error before any tool ran (loop.ts): kept with no answer, then thrown as ever.
      await this.#keepTurn({
        ...facts,
        answer: null,
        stop: 'error',
        outside: opts.outside === true || opts.image !== undefined,
        models,
        rounds: 0,
        usd: picked.usd,
        ms: Math.round(performance.now() - t0),
      })
      throw err
    }
    // Kept though a retry's answer replaces this one: the first try's reads are part of the turn.
    const firstOutside = result.outside === true
    let answered: Route = route
    if (!signal.aborted && !sent.photo && shouldRetry(route, result, settings)) {
      models.push(settings.model.escalation)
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
          ...(result.wrote === undefined && retry.wrote === undefined
            ? {}
            : { wrote: [...(result.wrote ?? []), ...(retry.wrote ?? [])] }),
          ...(result.searches === undefined && retry.searches === undefined
            ? {}
            : { searches: (result.searches ?? 0) + (retry.searches ?? 0) }),
        }
        answered = { model: settings.model.escalation, reason: 'retry' }
      } else if (retry !== null) {
        result = { ...result, usd: result.usd + retry.usd }
      }
    }
    // The router's call is part of the message's cost.
    result = { ...result, usd: result.usd + picked.usd }
    // What the turn held joins the chat's waiting plan, or opens one (ADR-0050). A plan turn that
    // held nothing still renews the plan's time. A plain message's turn that read outside text
    // opens none (#306): what it held waits for its own Run, apart from the owner's list.
    let plan: Plan | null | undefined
    let full = 0
    try {
      const opens = second && (result.held?.length ?? 0) > 0 && result.outside !== true
      if (book !== undefined && (planning || opens)) {
        const added = await book.add(
          planChat,
          result.held ?? [],
          second ? { ran: result.wrote ?? [] } : {},
        )
        plan = added.plan
        full = added.skipped
        await this.#carryPlan(waiting, plan)
      }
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
          // The turn read text the owner didn't type (#306): the chat's next turns are told so.
          firstOutside || result.outside === true,
        )
        // Only a real signal starts the sticky window: never a sticky turn (it would renew
        // itself) or a model picked in "Try it".
        if (startsSticky(answered, opts.model !== undefined)) {
          await this.#memory.setLastRoute(channel, chat, answered.model, this.#now())
        }
      }
    } catch (err) {
      // A change already went through and chat memory has no record of it: a door's Try again
      // would run the whole message, and the change, again. An ActionError says so with none.
      if (result.ran.some((r) => r.writes && r.outcome !== 'failed')) {
        // The error's name only: a database error can quote the row it was writing.
        const error = err instanceof Error ? err.name : typeof err
        this.#log.error({ channel, error }, 'a turn made changes, then could not note them')
        throw new ActionError('not_noted', NOT_NOTED_LINE, 500)
      }
      throw err
    }
    // An answer that names a portal the message didn't carry (#1116): core says so in its words.
    const missing = planning ? [] : this.#notAttached(picked, result, settings, statuses)
    const { counts } = input.prompt
    // Counts, names and portal ids only: the message, the answer and the owner's terms are theirs.
    this.#log.info(
      {
        channel,
        stop: result.stop,
        model: answered.model,
        reason: answered.reason,
        portals: picked.all ? 'all' : picked.ids,
        picked: picked.reason,
        // How many tools the request carried (#995): a plan turn's size, as a count.
        offered: input.prompt.tools.length,
        // Of Silas's own, how many Claude saw from the start and how many were deferred or, with
        // the fallback, left out (ADR-0058), with their portals' ids.
        loaded: counts.loaded,
        deferred: counts.deferred,
        ...(counts.how === null
          ? {}
          : { deferredAs: counts.how, deferredPortals: counts.deferredPortals }),
        ...(result.searches === undefined ? {} : { searches: result.searches }),
        rounds: result.rounds,
        tools: result.tools,
        held: result.held?.length ?? 0,
        ...(result.outside === true ? { outside: true } : {}),
        ...(afterOutside ? { afterOutside: true } : {}),
        ...(missing.length === 0 ? {} : { notAttached: missing.map((p) => p.id) }),
        // The facts recalled (#153): their ids and counts, never their text.
        ...(recalled === null ? {} : { recalled: recalled.summary }),
        usd: result.usd,
        ms: Math.round(performance.now() - t0),
      },
      'assistant answered',
    )
    if (missing.length > 0) {
      // After chat memory kept the answer, as the plan turn's line is: it is about this request.
      result = {
        ...result,
        text: `${result.text}\n\n${notAttachedLine(missing.map((p) => p.name))}`,
      }
    }
    const late = opts.late
    const left = planned?.left ?? []
    if (left.length > 0) {
      // After chat memory kept the answer: the line is about this request, not the conversation.
      result = { ...result, text: `${result.text}\n\n${leftOutLine(left)}` }
    }
    if (full > 0) result = { ...result, text: `${result.text}\n\n${fullLine(full)}` }
    const out: AskResult = {
      ...result,
      ...(left.length === 0 ? {} : { leftOut: left }),
      ...(afterOutside || firstOutside ? { afterOutside: true as const } : {}),
      ...(plan === undefined ? {} : { plan }),
      ...(book === undefined
        ? {}
        : {
            planWas:
              waiting === null
                ? null
                : { id: waiting.id, ...(waiting.msg === undefined ? {} : { msg: waiting.msg }) },
          }),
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
      ...(recalled === null ? {} : { recalled: recalled.summary }),
    }
    // After core's own lines, so the record keeps what the owner was sent (ADR-0065).
    const held = result.held ?? []
    const turn = await this.#keepTurn({
      ...facts,
      answer: out.text,
      stop: result.stop,
      outside: firstOutside || result.outside === true,
      deferred: counts.how === null ? null : counts.deferredPortals,
      notAttached: missing.length === 0 ? null : missing.map((p) => p.id),
      models,
      rounds: result.rounds,
      ran:
        result.ran.length === 0
          ? null
          : result.ran.map((r) => ({
              tool: r.tool,
              writes: r.writes,
              outcome: r.outcome,
              gist: r.gist ?? '',
            })),
      held:
        held.length === 0
          ? null
          : held.map((h) => ({
              tool: h.tool,
              gist: inputGist(h.input),
              ...(h.outside === true ? { outside: true as const } : {}),
            })),
      plan: held.length > 0 && plan !== undefined && plan !== null ? plan.id : null,
      searches: result.searches ?? null,
      usd: result.usd,
      ms: Math.round(performance.now() - t0),
    })
    if (turn !== null) {
      // The tool that changes a plan's list is answered in the turn, never in `ran` (ADR-0050).
      const own = new Set(
        input.prompt.groups.flatMap((g) =>
          g.tools.filter((t) => t.action === PLAN_EDIT_ACTION).map((t) => t.tool),
        ),
      )
      await this.#mark(
        turn,
        turnMarks({
          stop: result.stop,
          answer: out.text,
          ran: result.ran,
          held: held.length,
          confirms: result.confirms?.length ?? 0,
          inTurn: result.tools.some((t) => own.has(t)),
          notAttached: missing.map((p) => p.id),
        }),
      )
    }
    return turn === null ? out : { ...out, turn }
  }

  /**
   * Marks the chat's last turn when this message, sent under CORRECTION_MS after its answer,
   * corrects it or nearly repeats it (#1201, marks.ts `correctionOf`). No AI; never throws.
   */
  async #markCorrection(
    channel: Channel,
    chat: string,
    text: string,
    sent: Date,
    at: Date,
  ): Promise<void> {
    if (this.#turns === undefined || this.#marks === undefined) return
    try {
      const last = await this.#turns.latest(channel, chat)
      if (last?.answer == null) return
      const ago = sent.getTime() - new Date(last.at).getTime()
      if (ago < 0 || ago >= CORRECTION_MS) return
      const word = correctionOf(text, last.asked, last.answer)
      if (word !== null) await this.#mark(last.id, [{ kind: 'correction', detail: word }], at)
    } catch (err) {
      const error = err instanceof Error ? err.name : typeof err
      this.#log.warn({ channel, error }, 'could not check for a correction')
    }
  }

  /** Writes a turn's marks (#1201). Never throws; the log has the turn's id and the kinds. */
  async #mark(turn: number, marks: readonly NewMark[], at = this.#now()): Promise<void> {
    if (this.#marks === undefined || marks.length === 0) return
    try {
      await this.#marks.add(turn, marks, at)
      this.#log.info({ turn, kinds: marks.map((m) => m.kind) }, 'marked a turn')
    } catch (err) {
      const error = err instanceof Error ? err.name : typeof err
      this.#log.warn({ turn, error }, 'could not mark a turn')
    }
  }

  /**
   * Keeps the turns that joined the chat's plan with it after this turn changed it (#1200): a
   * change stores the list as a new row, so they move to it; a plan this turn emptied ended with
   * no Save. A plan made afresh (the old one went while the turn ran) carries nothing over. Never
   * throws: a failure logs the error's name.
   */
  async #carryPlan(waiting: Plan | null, plan: Plan | null): Promise<void> {
    if (this.#turns === undefined || waiting === null || plan?.id === waiting.id) return
    const same = (a: Plan['items'][number], b: Plan['items'][number]) =>
      a.n === b.n && a.action === b.action && JSON.stringify(a.input) === JSON.stringify(b.input)
    try {
      const carried = plan !== null && waiting.items.some((w) => plan.items.some((i) => same(w, i)))
      // A saved or cancelled plan's turns already have their answer: settling touches none.
      if (carried) await this.#turns.movePlan(waiting.id, plan.id)
      else await this.#turns.settlePlan(waiting.id, 'plan-cancelled', this.#now())
    } catch (err) {
      const error = err instanceof Error ? err.name : typeof err
      this.#log.warn({ plan: waiting.id, error }, "could not carry a plan's turns")
    }
  }

  /**
   * Keeps a turn in the record (ADR-0065), and answers its id; null without the record or when
   * the write failed. A failure logs the error's name only and never changes the answer.
   */
  async #keepTurn(turn: Omit<NewTurn, 'at'>): Promise<number | null> {
    if (this.#turns === undefined) return null
    try {
      return await this.#turns.keep({ ...turn, at: this.#now().toISOString() })
    } catch (err) {
      // The error's name only: a database error can quote the row it was writing.
      const error = err instanceof Error ? err.name : typeof err
      this.#log.warn({ channel: turn.channel, error }, 'could not keep a turn')
      return null
    }
  }

  /**
   * The portals an answer names by name whose tools the message didn't carry (#1116): set up, with
   * a tool on, and left out by the selection. Deterministic, from the answer's words; none when
   * the message carried every portal or the turn stopped early.
   */
  #notAttached(
    picked: Selection,
    result: TurnResult,
    settings: AssistantSettings,
    statuses: ReadonlyMap<string, PortalStatus>,
  ): PortalInfo[] {
    // Every portal is on a reaching turn's message (#1184), deferred or loaded.
    if (picked.all || this.#reaches(picked)) return []
    if (result.stop !== 'answered' && result.stop !== 'cut-short') return []
    // Only an answer that says it couldn't: a coach's answer names other portals all the time.
    if (!CANT.test(result.text)) return []
    const said = words(result.text)
    const groups = withStatuses(this.#groups(settings), statuses).filter(
      (g) => g.setup === undefined,
    )
    return portalsOf(groups, this.#host.registry.plugins).filter(
      (p) =>
        !picked.ids.includes(p.id) &&
        groups.some((g) => g.key === p.id && g.tools.some((t) => t.on)) &&
        hasExactTerm(said, words(p.name)),
    )
  }

  /**
   * Keeps a note in a chat of what the owner's Save of a plan ran, or that they cancelled it
   * (#975, #999), so the next turn knows what went through and what was left out, and never
   * offers to log it again. `lines` are core's own words, one per item. No AI call. Never throws;
   * the log has the count, never the words.
   */
  async notePlan(
    channel: Channel,
    chat: string,
    what: 'saved' | 'cancelled',
    lines: readonly string[],
  ): Promise<void> {
    if (lines.length === 0) return
    const text = `${what === 'saved' ? PLAN_SAVED_HEAD : PLAN_CANCELLED_HEAD}${lines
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

  /**
   * A chat as its own door shows it (ADR-0050, #1001): the questions and answers chat memory
   * still holds, oldest first, with core's notes of a plan saved or cancelled between them. What
   * Silas no longer has in mind is not in it. A weekly report (#147) is Silas's alone: the question
   * it is kept under is no one's words. No AI call.
   */
  async thread(channel: Channel, chat: string): Promise<ThreadEntry[]> {
    const turns = this.store.get().limits.memoryTurns
    const rows = await this.#memory.recent(channel, chat, turns, this.#now())
    return rows.flatMap((r): ThreadEntry[] => {
      const at = r.at.toISOString()
      if (r.role === 'user') return r.text === BRIEF_ASK ? [] : [{ who: 'owner', at, text: r.text }]
      if (r.role === 'assistant') return [{ who: 'silas', at, text: r.text }]
      // Only a plan's note is the chat's own; any other is something sent elsewhere.
      if (r.text.startsWith(PLAN_SAVED_HEAD)) {
        return [{ who: 'core', at, text: `Saved: ${r.text.slice(PLAN_SAVED_HEAD.length)}` }]
      }
      if (r.text.startsWith(PLAN_CANCELLED_HEAD)) {
        const what = r.text.slice(PLAN_CANCELLED_HEAD.length)
        return [{ who: 'core', at, text: `Cancelled, nothing was saved: ${what}` }]
      }
      return []
    })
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
