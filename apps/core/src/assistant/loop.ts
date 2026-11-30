// The assistant's tool loop for one message (ADR-0011), ported from v0.1's hAsk(). The prompt and
// tools are built once and kept for every round, and each of Claude's turns goes back unchanged,
// so the conversation is append-only within a message (preserved thinking) and the cached prefix
// holds. Tools run through the plugin host, like any action. A tool's chat photos go to the chat
// (chat-photo.ts), and Claude gets a note in their place. Logs record names, counts, costs and
// durations, never message or tool text.
//
// A turn can end early: an AI cap, an AI error, or its signal (a deadline, core stopping). If a
// tool ran before that, the reply says why the turn stopped and what its tools already did, built
// from the turn's own record with no AI call, so the owner doesn't ask for the same write twice.
//
// A caller may hear the answer as it is written (`onProgress`, #210): each round's text as the
// API streams it, and the portals whose tools run in between. It is the same call either way.
//
// Silas can't come back to a conversation on its own, so an answer that promises to check or
// get back later (`promisesLater`) goes back to Claude once, with tools still allowed,
// to do that check now and answer again. The owner only ever gets the answer after it.
//
// Outside content is data (#306): a photo, and the result of an action whose contract says
// `outside`, reach Claude inside the outside wrapper (outside.ts). A turn whose door says it
// carries outside text, or once such a result comes back, holds every call that changes
// something for the owner's Run button, over every other rule that would run it. Reads still
// run, `never` is still refused, and the log says only that it held and why. One call is let
// through (ADR-0080, own-ask.ts): the Amazon confirm with empty input, when the owner's own typed
// words asked for the cart and all the outside text so far is Amazon's.
//
// Deferred tools (ADR-0058): a turn that would send every portal sends most of their tools with
// `defer_loading`, and Claude finds one with the API's search tool. The search runs on the API's
// side: its two blocks (`server_tool_use`, `tool_search_tool_result`) go back unchanged with the
// rest of Claude's turn and get no result from here. A found tool's call is a call like any
// other: it goes through `runTool`, so what it may do is what this turn offered, no more.
import type Anthropic from '@anthropic-ai/sdk'
import { ActionError, NOT_SET_UP, onlyReads, type AiImageType, type AiModel } from '@silas/sdk'
import { z } from 'zod'
import { abortable, timedOut } from '../abort.ts'
import type { AiStreamListener } from '../ai/client.ts'
import { TOOL_SEARCH_NAMES, type AiService } from '../ai/service.ts'
import type { Consent } from '../consent/consent.ts'
import type { ConsentDestination } from '../consent/grid.ts'
import type { Logger } from '../log.ts'
import type { PluginHost } from '../plugins/host.ts'
import type { AssistantPrompt } from './assistant.ts'
import {
  handOverChatPhoto,
  type AlbumSender,
  type HandedOver,
  type PhotoSender,
} from './chat-photo.ts'
import { RULE_CHANGE_KIND, ruleChangeButtons, TurnConfirm } from './rule-change.ts'
import type { Remembered } from './memory.ts'
import { callShape, deletesByOp, namedBy, switchKeys } from './named.ts'
import { OUTSIDE_HOLD, PHOTO_CLOSE, PHOTO_OPEN, wrapOutside } from './outside.ts'
import {
  meansEmpty,
  OWN_CART_ADD_ACTION,
  OWN_CART_ASK,
  OWN_CART_ASK_ACTION,
  ownCartAskMiss,
} from './own-ask.ts'
import type { ProgressListener, TurnProgress } from './progress.ts'
import { AUTOMATION_CHANGE_KIND, changesAutomation } from './automation-change.ts'
import { MEMORY_FORGET_KIND, memoryChange } from './memory-forget.ts'
import {
  ASSISTANT_PLUGIN,
  AUTOMATIONS_ACTION,
  MEMORY_ACTION,
  needsNaming,
  offeredTools,
  RULES_ACTION,
  SET_TILES_ACTION,
} from './prompt.ts'
import type { AssistantSettings } from './settings.ts'
import { CATALOG_PORTAL_CHARS } from './catalog-read.ts'
import { MAX_RESULT_CHARS, resultText, toolError, type ToolError } from './tool-result.ts'
import { inputGist } from './turns.ts'

export { MAX_RESULT_CHARS } from './tool-result.ts'

/**
 * A tool whose own read bounds its result past MAX_RESULT_CHARS (#1352): the automations tool's
 * catalog answers the kinds and one portal in one read, up to CATALOG_PORTAL_CHARS, with room for
 * its wrapper. Every other tool gets MAX_RESULT_CHARS.
 */
const RESULT_CHARS: ReadonlyMap<string, number> = new Map([
  [AUTOMATIONS_ACTION, CATALOG_PORTAL_CHARS + 1000],
])

/** Rounds that may call tools; one more after them may only answer (v0.1's limit). */
export const TOOL_ROUNDS = 6

export const ASSISTANT_SOURCE = 'assistant'

/**
 * How a turn ended. The last four are early ends: an AI cap, an AI error after a tool ran, the
 * signal aborted by a time limit (`AbortSignal.timeout()`), and the signal aborted for any other
 * reason (core stopping, or the caller went away).
 */
export const TURN_STOPS = [
  'answered',
  'refused',
  'cut-short',
  'cap',
  'error',
  'deadline',
  'cancelled',
] as const
export type TurnStop = (typeof TURN_STOPS)[number]

/** True for a turn that stopped before Claude gave its answer. */
export const endedEarly = (stop: TurnStop): boolean =>
  stop === 'cap' || stop === 'error' || stop === 'deadline' || stop === 'cancelled'

/** One tool call that reached its action. */
export interface ToolRun {
  /** The tool, as Claude names it. */
  tool: string
  /** The name the owner knows it by: the action's label, or its name. */
  label: string
  /** The action changes something (its contract's `mutates`). */
  writes: boolean
  /**
   * `unsure`: cut off, still running when the turn stopped, or its result was refused, so a
   * write may have gone through.
   */
  outcome: 'done' | 'failed' | 'unsure'
  /** The input's gist for the turns' record (ADR-0065, turns.ts `inputGist`); never the prompt's. */
  gist?: string
}

/**
 * A tool call an old message's turn kept back (#86): it changes something, so it waits for the
 * owner's Run button instead of running. Exactly what Claude asked for: the input is checked
 * against the action's contract here, and again when it runs.
 */
export interface HeldCall {
  /** The tool, as Claude names it. */
  tool: string
  action: string
  label: string
  input: unknown
  /**
   * It may come from text the owner didn't type (#306): held in a turn that read some, or in a
   * chat whose memory holds some while the owner's words don't name it. A list marks it and
   * shows its input whole.
   */
  outside?: true
}

/** A tool's result that left a question for the owner (#290). */
const Asked = z.object({ confirm: TurnConfirm })

export interface TurnResult {
  /** The answer, as Claude wrote it (light Markdown), or why there is none. */
  text: string
  /** The tools called, in order, as Claude names them. */
  tools: string[]
  rounds: number
  usd: number
  stop: TurnStop
  /** What each tool call that reached its action came to, in order. */
  ran: ToolRun[]
  /** The calls kept back for the owner's OK, in order and each once; absent when none. */
  held?: HeldCall[]
  /**
   * With `holdAfter`: the changes that ran before the turn began to hold, each exactly as asked;
   * absent when none ran.
   */
  wrote?: HeldCall[]
  /**
   * The questions a tool left for the owner (#290: a rule's edit or removal), for the door that
   * asked to show with their buttons; absent when none.
   */
  confirms?: TurnConfirm[]
  /**
   * The turn read text the owner didn't type (#306): its door said so, it had a photo, or an
   * outside action's result came back. What it held waits for Run; absent for any other turn.
   */
  outside?: true
  /**
   * How many times Claude searched the deferred tools (ADR-0058), failed searches included;
   * absent when it never did.
   */
  searches?: number
}

export interface TurnInput {
  prompt: AssistantPrompt
  settings: AssistantSettings
  /** The model for every round (route.ts picks it once per message). */
  model: AiModel
  history: readonly Remembered[]
  /** The message as Claude gets it: the owner's date and time, then the text. */
  message: string
  /**
   * A photo the owner sent with the message (#211), base64: it goes before the text in this
   * turn's request only, inside the outside wrapper, and makes the turn an outside one (#306).
   * Chat memory keeps the message's words, never the image.
   */
  image?: { mediaType: AiImageType; data: string } | null
  /**
   * The message carries text the owner didn't type (#306): a voice note's words, a quoted or
   * forwarded message. Every call that changes something is held with OUTSIDE_HOLD for the
   * owner's Run button, over `holdAfter` and every other rule that would run it; reads run.
   */
  outside?: boolean
  /**
   * The owner's own words of this message, when the door says they typed them (ADR-0080): never
   * for a forward, a quote's words, a photo, a voice note, an old message, a plan turn or a turn
   * Silas started. Only own-ask.ts reads it, for the one call it lets through a hold that outside
   * text made; null or absent, nothing is let through.
   */
  typed?: string | null
  /**
   * Cancels the turn, and carries why: a time limit (`AbortSignal.timeout()`) or anything else,
   * such as core stopping. The AI call in flight is dropped; a tool that is running is left to
   * finish by itself and listed as "may be done".
   */
  signal: AbortSignal
  /** Sends a tool's chat photo to the chat being answered; none for the hub's "Try it". */
  sendPhoto?: PhotoSender | null
  /** Sends a tool's chat photos as one album; without it they go one by one (#1035). */
  sendAlbum?: AlbumSender | null
  /**
   * Set for an old message (#86): every call of an action that changes something is held, not
   * run, and Claude gets `{ held: true, reason }` as its result. Reads run as usual.
   */
  hold?: string | null
  /**
   * A plain Telegram message (ADR-0050, ADR-0056): the first `left` changes run as ever, and so
   * does a later change shaped as one that already ran when the owner's `text` names its input
   * (named.ts). Every other later one is held with `reason`, as a plan turn holds them. The object
   * is the caller's, `ran` with it, so a retry of the turn goes on where the first try stopped.
   */
  holdAfter?: {
    left: number
    reason: string
    /** The owner's own words of this message, as typed; none: nothing runs by name. */
    text?: string | null
    /**
     * The calls that ran this turn, by their shape (named.ts `callShape`): only a later call of
     * the same shape runs by name, never another op or a switch the other way.
     */
    ran?: Set<string>
    /**
     * The chat's memory holds a turn under ten minutes old that read outside text (#306,
     * ADR-0061): every change, the first included, runs only when the owner's `text` names its
     * input (named.ts `namedBy`). Without it a later change of the same shape runs unnamed
     * (ADR-0062), unless its action has a `risk`: then the text must name it.
     */
    named?: boolean
    /** How many changes ran by this rule so far, the first included: at most SAME_KIND_RUNS. */
    runs?: number
  } | null
  /**
   * Tools the turn answers itself, by action name (ADR-0050: `assistant.planEdit`, which changes
   * only this chat's waiting list). The input is checked against the action's contract first;
   * the call never reaches the plugin host, is never held and is not in `ran`.
   */
  inTurn?: ReadonlyMap<string, (input: unknown) => Promise<unknown>> | null
  /**
   * Asked of each call as it is held (#1352, `Plans.held`): one of core's own that can't join a
   * list (an automation's save whose spec has problems) is refused with why and held nowhere;
   * otherwise `told` joins `held: true` in what Claude gets (the item's lines and needs).
   */
  holding?:
    | ((
        action: string,
        input: unknown,
      ) => Promise<{ refused: string } | { told: Record<string, unknown> } | null>)
    | null
  /**
   * Silas started the turn (ADR-0025): a call whose `may` is `ask` is held for the owner's Run
   * button, as an old message's writes are; only `auto` runs.
   */
  started?: boolean
  /**
   * Hears the answer as it is written (#210): each round's text so far, and the portals whose
   * tools run. None: the turn answers once, as before. Either way the calls are the same.
   */
  onProgress?: ProgressListener | null
  /**
   * Where the tools' results go (#112): the AI, and the turn's chat door. Each call is checked
   * against the owner's consent again as it runs; `['ai']` when not given.
   */
  doors?: readonly ConsentDestination[]
}

/** What Claude gets for a tool consent keeps back (#112): unavailable, and why in plain words. */
export const classOffText = (to: string): string =>
  to === 'ai'
    ? "Unavailable: the owner keeps this tool's kind of data from the AI. Don't guess what it would say."
    : "Unavailable in this chat: the owner keeps this tool's kind of data off it. Say it can be seen in the hub, and don't guess what it would say."

/**
 * How many changes of one kind a plain Telegram message runs at once (ADR-0062): its first and
 * more of the same shape. Past it the rest wait in the list.
 */
export const SAME_KIND_RUNS = 20

/** What Claude gets in place of an `ask` call's result in a turn Silas started (ADR-0025). */
export const STARTED_HOLD =
  "you started this turn, and the owner's settings ask for their OK first; they get a Run button " +
  "for this after your answer. Don't call this tool again: say what is waiting for them."

/** What a refused turn says (#1064): Silas's own short line. */
export const REFUSED = "I can't help with that one."

/** One owner-facing sentence per refusal category the API names (#1064); others get none. */
export const REFUSAL_REASONS: Readonly<Record<string, string>> = {
  cyber:
    "That looks like a request to break into or trick a system or a person, so I won't write it.",
  bio: "That touches on something that could cause biological harm, so I'll leave it.",
  general_harms: "That looks like it could cause harm, so I'll leave it.",
  frontier_llm: "That one is outside what I'm allowed to help with.",
  reasoning_extraction: "I can't show my working that way, but I'm glad to explain the answer.",
}

/** The refused turn's text: REFUSED, then the category's sentence when there is one. */
export const refusalText = (category: string | null): string => {
  const reason = category === null ? undefined : REFUSAL_REASONS[category]
  return reason === undefined ? REFUSED : `${REFUSED} ${reason}`
}

/**
 * Calls that are only for what the owner asks in a message (#977: the desktop is the owner's;
 * #293: so is an automation made, changed or removed; #152: and a fact kept or forgotten): in a
 * turn Silas started they are refused, not held, so no Run button of its own making asks for them.
 */
const ownerAskedOnly = (action: string, input: unknown): boolean =>
  action === SET_TILES_ACTION || changesAutomation(action, input) || memoryChange(action, input)

/** The tools that may leave a question of core's, each with the one kind it may leave. */
const ASKING: ReadonlyMap<string, string> = new Map([
  [RULES_ACTION, RULE_CHANGE_KIND],
  [AUTOMATIONS_ACTION, AUTOMATION_CHANGE_KIND],
  [MEMORY_ACTION, MEMORY_FORGET_KIND],
])

/** Each name once, with a count when it ran more than once. */
function named(runs: readonly ToolRun[]): string {
  const counts = new Map<string, number>()
  for (const r of runs) counts.set(r.label, (counts.get(r.label) ?? 0) + 1)
  return [...counts].map(([label, n]) => (n > 1 ? `${label} ×${String(n)}` : label)).join(', ')
}

/**
 * What a turn that stopped early tells the owner: why, then what its tools already did. Plain
 * words: it is a warning. Chat memory keeps it, so the next turn knows which writes went through.
 */
export function earlyEndText(why: string, ran: readonly ToolRun[]): string {
  if (ran.length === 0) return `${why} Nothing ran before that, so nothing was changed.`
  const read = ran.filter((r) => !r.writes)
  const wrote = ran.filter((r) => r.writes)
  const lists: [string, ToolRun[]][] = [
    ['Done', wrote.filter((r) => r.outcome === 'done')],
    ['May be done (no clear answer)', wrote.filter((r) => r.outcome === 'unsure')],
    ['Tried, but failed', ran.filter((r) => r.outcome === 'failed')],
    ['Looked up', read.filter((r) => r.outcome === 'done')],
    ['Did not finish', read.filter((r) => r.outcome === 'unsure')],
  ]
  return [
    why,
    '',
    'What ran before that:',
    ...lists
      .filter(([, runs]) => runs.length > 0)
      .map(([what, runs]) => `- ${what}: ${named(runs)}`),
    ...(read.length === ran.length ? ['Nothing was changed.'] : []),
  ].join('\n')
}

/**
 * A promise to check, confirm or get back to something later: "I'll check the plan to make sure
 * it saved", "let me verify". Never "I'll check it off" or "I'll check in", which are things a
 * portal does. Matched on the whole answer; a false match only costs one more round.
 */
const LATER = new RegExp(
  String.raw`\b(?:i['’]ll|i will|i['’]m going to|i am going to|let me)\s+` +
    String.raw`(?:(?:now|just|quickly|also|first|then|still|go|and)\s+)*` +
    String.raw`(?:double[- ]check|re-?check|check(?!\s+in\b)(?!\s+(?:\S+\s+){0,2}off\b)|verify|confirm|look into|make sure|find out|get back|come back|follow up|report back|circle back)\b`,
  'i',
)

/** Whether an answer promises a check or a reply later, which can never come. */
export const promisesLater = (text: string): boolean => LATER.test(text)

/** What Claude gets when its answer promised a later check: one more go, with tools. */
export const CHECK_NOW =
  "[From core, not the owner: your answer says you'll check, confirm or get back to something " +
  "later, but you can't come back to this conversation on your own. (A nudge or reminder a " +
  'portal sends at a set time still goes out: keep that.) Do any other check now with your ' +
  'tools, then give your whole answer again with what you found. If it waits on something only ' +
  'the owner can tell you, say what you need instead.]'

/** The reason core's own stop paths abort with (the Telegram service and the plugin host). */
const CORE_STOPPING = 'core is stopping'

/** Why the signal ended the turn, for the owner. */
export function cancelText(signal: AbortSignal): string {
  if (timedOut(signal)) return '⚠️ This took too long, so I stopped.'
  // Only core's own reason is quoted. Any other is technical ("This operation was aborted").
  const reason: unknown = signal.reason
  const stopping = reason instanceof Error && reason.message === CORE_STOPPING
  return `⚠️ I was stopped before I finished${stopping ? ` (${CORE_STOPPING})` : ''}.`
}

/**
 * The host's endings for an action that ran, or may still be running: it stopped waiting for it,
 * or refused its result. Either way a write may have landed.
 */
const CUT_OFF: ReadonlySet<string> = new Set(['timeout', 'aborted', 'invalid_output'])
/** The host's endings for a call it turned away: the action never ran. */
const TURNED_AWAY: ReadonlySet<string> = new Set(['invalid_input', 'unknown_action'])

const textOf = (content: readonly Anthropic.ContentBlock[]): string =>
  content
    .map((b) => (b.type === 'text' ? b.text : ''))
    .join('')
    .trim()

export async function runTurn(
  deps: {
    ai: AiService
    host: PluginHost
    log: Logger
    /** The owner's consent (#112): each call is checked again as it runs. */
    consent?: Pick<Consent, 'forTool'>
  },
  input: TurnInput,
): Promise<TurnResult> {
  const { prompt, settings, signal } = input
  const offered = new Map(offeredTools(prompt.groups).map((t) => [t.tool, t]))
  /** The tools consent kept back from the prompt (#112): refused as unavailable, never run. */
  const classOff = new Map(prompt.groups.flatMap((g) => (g.classOff ?? []).map((o) => [o.tool, o])))
  const doors = input.doors ?? ['ai']
  /** The tools of a portal that needs setup (#206): never offered, and answered with its step. */
  const notSetUp = new Map(
    prompt.groups.flatMap((g) =>
      g.setup === undefined ? [] : g.tools.map((t) => [t.tool, g.setup ?? ''] as const),
    ),
  )
  const switchedOff = new Set(
    prompt.groups.flatMap((g) => g.tools.filter((t) => !t.on).map((t) => t.tool)),
  )
  /**
   * The tools the fallback left out (ADR-0058: tool search off, so a portal the turn doesn't
   * point at sent its read tools only), each with its portal's name: never offered, and answered
   * with the words that a change there needs the portal named.
   */
  const unnamed = new Map(
    prompt.groups.flatMap((g) => (g.writesOff ?? []).map((tool) => [tool, g.name] as const)),
  )
  const image = input.image ?? null
  const messages: Anthropic.MessageParam[] = [
    ...input.history.map((m) => ({ role: m.role, content: m.text })),
    {
      role: 'user',
      content:
        image === null
          ? input.message
          : [
              // A photo's words are outside text too (#306): it sits inside the wrapper.
              { type: 'text', text: PHOTO_OPEN },
              {
                type: 'image',
                source: { type: 'base64', media_type: image.mediaType, data: image.data },
              },
              { type: 'text', text: PHOTO_CLOSE },
              { type: 'text', text: input.message },
            ],
    },
  ]
  /**
   * The turn carries text the owner didn't type (#306): from its door, or from the moment an
   * outside action's result came back. Never unset within the turn.
   */
  let outside = input.outside === true || image !== null
  /** The actions whose outside results this turn read, for the owner's cart ask (ADR-0080). */
  const outsideFrom = new Set<string>()
  /**
   * The cart's add (ADR-0080): `now`, it came back ok in a round of this turn; `before`, in an
   * earlier round, which is what a confirm reads. `before` is set only between rounds, so a
   * confirm asked beside the add, in the same round, never sees it.
   */
  const cartAdded = { now: false, before: false }
  /** The owner's cart ask was granted this turn: once, so a second confirm is held. */
  let ownAskUsed = false
  // The owner's typed words count only in a turn with nothing else to say they aren't (ADR-0080):
  // its door's outside text, a photo, an old message's or a plan's hold, or Silas starting it.
  const typed =
    input.outside === true ||
    image !== null ||
    (input.hold ?? null) !== null ||
    input.started === true
      ? null
      : (input.typed ?? null)
  const used: string[] = []
  const ran: ToolRun[] = []
  const held: HeldCall[] = []
  const wrote: HeldCall[] = []
  const confirms: TurnConfirm[] = []
  const hold = input.hold ?? null
  const holdAfter = input.holdAfter ?? null
  let usd = 0
  /** How many times Claude searched the deferred tools (ADR-0058). */
  let searches = 0
  /** The answer went back once for promising a later check: the next one stands. */
  let sentBack = false

  /** The result, with the held calls when there are any. */
  const ended = (r: TurnResult): TurnResult => ({
    ...r,
    ...(held.length === 0 ? {} : { held: [...held] }),
    ...(wrote.length === 0 ? {} : { wrote: [...wrote] }),
    ...(confirms.length === 0 ? {} : { confirms: [...confirms] }),
    ...(outside ? { outside: true as const } : {}),
    ...(searches === 0 ? {} : { searches }),
  })
  /** The reply for a turn that stops here: why, then what ran. */
  const early = (stop: TurnStop, why: string, rounds: number): TurnResult => {
    // Copies: a tool that is still running fills in its own entry later.
    const record = ran.map((r) => ({ ...r }))
    return ended({ text: earlyEndText(why, record), tools: used, rounds, usd, stop, ran: record })
  }
  const cancelled = (rounds: number): TurnResult =>
    early(timedOut(signal) ? 'deadline' : 'cancelled', cancelText(signal), rounds)
  /** Asked afresh each time: the signal can abort during any await. */
  const aborted = (): boolean => signal.aborted

  /** The caller's listener; dropped for the rest of the turn once it throws. */
  let listen = input.onProgress ?? null
  /** Each tool's portal name, by the name Claude calls it; core's own tools have none. */
  const portalOf = new Map(
    prompt.groups
      .filter((g) => g.key !== ASSISTANT_PLUGIN)
      .flatMap((g) => g.tools.map((t) => [t.tool, g.name] as const)),
  )
  const tell = (p: TurnProgress) => {
    if (listen === null || aborted()) return
    try {
      listen(p)
    } catch (err) {
      listen = null
      // The error's name only: a listener's error can quote the answer.
      const error = err instanceof Error ? err.name : typeof err
      deps.log.warn({ error }, 'a progress listener failed; the turn goes on without it')
    }
  }
  /**
   * Hears one round as the API streams it: its text so far, until it calls a tool; then only
   * which portals it calls. A cancelled turn tells nothing more.
   */
  const hear = (): AiStreamListener | undefined => {
    if (listen === null) return undefined
    let said = ''
    const calling: string[] = []
    return (piece) => {
      if (piece.type === 'tool') {
        calling.push(piece.name)
        tell({
          kind: 'tools',
          portals: [...new Set(calling.flatMap((t) => portalOf.get(t) ?? []))],
        })
        return
      }
      // A round that calls a tool isn't the answer: its words stop showing.
      if (calling.length > 0) return
      said += piece.text
      const text = said.trim()
      if (text !== '') tell({ kind: 'text', text })
    }
  }

  const runTool = async (call: Anthropic.ToolUseBlock): Promise<Anthropic.ToolResultBlockParam> => {
    used.push(call.name)
    const t0 = performance.now()
    const tool = offered.get(call.name)
    /** What Claude gets: the output, a hold, or one of the tool error shapes (#206). */
    let result: unknown
    let failed: boolean
    let photo: HandedOver | null = null
    let kept = false
    const impl = tool === undefined ? undefined : deps.host.action(tool.action)
    // A tool whose result carries a class the owner keeps from the AI or this turn's door (#112):
    // left out of the prompt, or blocked since it was built. Refused before anything else: it is
    // never run and never held.
    const refusal = tool === undefined ? null : (deps.consent?.forTool(tool.action, doors) ?? null)
    const withheld =
      classOff.get(call.name) ??
      (tool === undefined || refusal === null ? undefined : { action: tool.action, ...refusal })
    // A call that only reads (#989): a read action, or the list of a tool that also writes.
    const reads = impl !== undefined && onlyReads(impl.contract, call.input)
    // A turn that read outside text holds every write (#306), and so does an old message (#86),
    // whatever `may` says; a turn Silas started holds every `ask` call (ADR-0025). The outside
    // hold comes first: it wins over every rule below that would run a change, a plain message's
    // names included. `never` isn't offered, and is refused here if asked for. Decided before the
    // first await: a call asked for beside an outside read, in the same round, was chosen before
    // its result came back.
    // The one exception (ADR-0080, own-ask.ts): the owner's own cart ask's confirm, after this
    // turn's add came back ok, lifts for this one call the holds outside text made (this turn's,
    // and the ten minutes after one) and the plain message's hold on a later change of another
    // action (below). Granted once a turn, the moment it is decided, before any await: a second
    // confirm, in the same round or a later one, is held as before. Its input may spell its
    // defaults out (#1340): it counts when it means the same as an empty one to its own schema.
    const cartAsk =
      tool?.action === OWN_CART_ASK_ACTION && !reads && (outside || holdAfter?.named === true)
    const miss = cartAsk
      ? ownCartAskMiss(impl !== undefined && meansEmpty(impl.contract.input, call.input), {
          typed,
          outsideFrom,
          added: cartAdded.before,
          used: ownAskUsed,
        })
      : null
    const ownAsk = cartAsk && miss === null
    if (ownAsk) ownAskUsed = true
    if (miss !== null) {
      // The first condition that failed, by its code: never the owner's words or the input.
      deps.log.info(
        { tool: call.name, rule: OWN_CART_ASK, miss },
        "the owner's own cart ask did not apply to the confirm",
      )
    }
    let why =
      tool === undefined
        ? null
        : outside && !reads && !ownAsk
          ? OUTSIDE_HOLD
          : hold !== null && !reads
            ? hold
            : input.started === true && tool.may !== 'auto'
              ? STARTED_HOLD
              : null
    /** This call reached an action whose result is an outside service's text (#306). */
    let readOutside = false
    // Answered by the turn itself, never by the plugin host (ADR-0050).
    const own = tool === undefined ? undefined : input.inTurn?.get(tool.action)
    // The first change of a plain message runs, and so do later ones of the same action in the
    // same shape, up to SAME_KIND_RUNS in all; any other later one is held (ADR-0050, ADR-0056,
    // ADR-0062). Decided before the first await, so parallel calls are counted in the order
    // Claude asked. A call the action would refuse for its input counts as none: it never runs.
    // While the chat's memory holds a recent outside turn (`named`, #306), every change must be
    // named by the words, the first too.
    let first = false
    if (
      holdAfter !== null &&
      withheld === undefined &&
      why === null &&
      own === undefined &&
      tool !== undefined &&
      tool.may !== 'never' &&
      !reads &&
      !(input.started === true && ownerAskedOnly(tool.action, call.input)) &&
      (impl?.contract.input.safeParse(call.input).success ?? true)
    ) {
      const text = holdAfter.text ?? ''
      const runs = holdAfter.runs ?? 0
      // Its switches (an enum's value) are part of its kind, so a switch the other way is another.
      const switches = impl === undefined ? null : switchKeys(impl.contract.input)
      const kind = callShape(tool.action, call.input, switches ?? new Set())
      if (holdAfter.left > 0 && (holdAfter.named !== true || namedBy(text, call.input))) {
        holdAfter.left--
        holdAfter.runs = runs + 1
        first = true
        holdAfter.ran?.add(kind)
      } else if (
        runs < SAME_KIND_RUNS &&
        holdAfter.ran?.has(kind) === true &&
        // A risky action (it deletes, moves money or holds a secret, or an op of it deletes), one
        // whose schema can't be read, and every change after a recent outside turn still run
        // only what the words name, as ADR-0056 had it.
        ((holdAfter.named !== true &&
          impl !== undefined &&
          switches !== null &&
          impl.contract.risk === undefined &&
          !deletesByOp(call.input)) ||
          namedBy(text, call.input))
      ) {
        // More of the change the owner asked for (ADR-0056, ADR-0062): it runs as the first did,
        // and a list shows it as done.
        holdAfter.runs = runs + 1
        first = true
      } else if (ownAsk) {
        // The owner's own cart ask (ADR-0080 decision 6): its confirm follows the add the words
        // asked for, though it is another action and its empty input names nothing, so this hold
        // on a later change (and, after a recent outside turn, its naming test) is lifted for
        // this one call. It takes the first change's place when that is still free, so nothing
        // else gets it, and it counts as one of the turn's runs.
        if (holdAfter.left > 0) holdAfter.left--
        holdAfter.runs = runs + 1
        first = true
      } else {
        why = holdAfter.reason
      }
    }
    const step = notSetUp.get(call.name)
    const portal = unnamed.get(call.name)
    if (withheld !== undefined) {
      failed = true
      result = {
        error: 'failed',
        code: 'class_blocked',
        message: classOffText(withheld.to),
      } satisfies ToolError
      // The class, where it may not go and the action's name: never its input.
      deps.log.info(
        { class: withheld.class, destination: withheld.to, action: withheld.action },
        'a tool call was kept back: the owner keeps its class from there',
      )
    } else if (tool === undefined && step !== undefined) {
      failed = true
      result = { error: NOT_SET_UP, step } satisfies ToolError
    } else if (tool === undefined && portal !== undefined) {
      // Left out by the fallback (ADR-0058): refused, and Claude is told what the owner must do.
      failed = true
      result = {
        error: 'failed',
        code: 'not_attached',
        message: needsNaming(portal),
      } satisfies ToolError
    } else if (tool === undefined || tool.may === 'never') {
      failed = true
      const off = switchedOff.has(call.name)
      result = {
        error: 'failed',
        code: off ? 'not_allowed' : 'unknown_tool',
        message: off
          ? "The owner doesn't let you use this tool (Never, in the portal masters or Assistant settings)."
          : 'Unknown tool.',
      } satisfies ToolError
    } else if (own !== undefined) {
      const parsed = impl?.contract.input.safeParse(call.input)
      if (parsed?.success !== true) {
        failed = true
        result = toolError({
          ok: false,
          status: 400,
          error: 'invalid_input',
          issues: parsed?.error.issues ?? [],
        })
      } else {
        try {
          result = await own(parsed.data)
          failed = false
        } catch (err) {
          failed = true
          if (!(err instanceof ActionError)) {
            deps.log.error({ err, tool: call.name }, 'a tool the turn answers itself failed')
          }
          result = {
            error: 'failed',
            code: err instanceof ActionError ? err.code : 'internal',
            ...(err instanceof ActionError ? { message: err.message } : {}),
          } satisfies ToolError
        }
      }
    } else if (input.started === true && ownerAskedOnly(tool.action, call.input)) {
      failed = true
      result = {
        error: 'failed',
        code: 'not_allowed',
        message: 'Only when the owner asks for it in a message: never in a turn you started.',
      } satisfies ToolError
    } else if (why !== null) {
      // An old message: nothing that changes something runs now (#86). Input the action would
      // refuse goes back to Claude as the host would answer it, so what is held can run.
      const parsed = impl?.contract.input.safeParse(call.input)
      if (parsed !== undefined && !parsed.success) {
        failed = true
        result = toolError({
          ok: false,
          status: 400,
          error: 'invalid_input',
          issues: parsed.error.issues,
        })
      } else {
        failed = false
        kept = true
        // Asked for again, it is still held once: Run must not do it twice.
        const same = JSON.stringify(call.input)
        let entry: HeldCall | null = null
        if (!held.some((h) => h.action === tool.action && JSON.stringify(h.input) === same)) {
          // Marked for whoever lists it (#306): the turn read outside text, or the chat's memory
          // holds some and the owner's words don't name this change.
          const marked =
            why === OUTSIDE_HOLD ||
            (holdAfter?.named === true && !namedBy(holdAfter.text ?? '', call.input))
          // Pushed before the await below, so the list keeps the order Claude asked in.
          entry = {
            tool: call.name,
            action: tool.action,
            label: tool.label,
            input: call.input,
            ...(marked ? { outside: true as const } : {}),
          }
          held.push(entry)
        }
        result = { held: true, reason: why }
        // One of core's own calls that can't be saved is refused here and held nowhere (#1352);
        // one held is told in core's words, so Claude needs no second read to answer.
        const words = (await input.holding?.(tool.action, call.input)) ?? null
        if (words !== null && 'refused' in words) {
          if (entry !== null) held.splice(held.indexOf(entry), 1)
          failed = true
          kept = false
          result = { error: 'failed', code: 'refused', message: words.refused } satisfies ToolError
        } else if (words !== null) {
          result = { held: true, reason: why, ...words.told }
        }
      }
    } else {
      const run: ToolRun = {
        tool: call.name,
        label: tool.label,
        writes: !reads,
        outcome: 'unsure',
        gist: inputGist(call.input),
      }
      ran.push(run)
      // The action, the rule's name and a count: never the owner's words (ADR-0080).
      if (ownAsk) {
        deps.log.info(
          {
            tool: call.name,
            action: tool.action,
            rule: OWN_CART_ASK,
            outsideReads: outsideFrom.size,
          },
          "the owner's own cart ask: the confirm runs with no Run press",
        )
      }
      // Not the turn's signal: cancelling the turn must not stop a write halfway. The action
      // still ends at its own time limit and when core stops.
      // An assistant tool returns data and never calls AI itself (#138).
      const outcome = await deps.host.call(tool.action, call.input, {
        via: 'assistant',
        caller: { kind: 'assistant', id: 'loop' },
      })
      // Its result is an outside service's text (#306), an error's message too: Claude gets it
      // marked, and from now on every change of this turn waits for the owner.
      if (impl?.contract.outside === true) {
        readOutside = true
        outsideFrom.add(tool.action)
        if (!outside) {
          outside = true
          deps.log.info({ tool: call.name }, 'a tool read outside text: later changes are held')
        }
      }
      failed = !outcome.ok
      // The cart's add went through (ADR-0080): a confirm in a later round may follow it.
      if (outcome.ok && tool.action === OWN_CART_ADD_ACTION) cartAdded.now = true
      // The tool's own question, of its one kind: nothing has changed yet.
      const kind = ASKING.get(tool.action)
      const parsedAsk = outcome.ok && kind !== undefined ? Asked.safeParse(outcome.output) : null
      const asked =
        parsedAsk?.success === true && parsedAsk.data.confirm.kind === kind ? parsedAsk.data : null
      // A change that only asked isn't one that ran: a list made later never shows it as done.
      if (outcome.ok && first && asked === null) {
        wrote.push({ tool: call.name, action: tool.action, label: tool.label, input: call.input })
      }
      if (outcome.ok) run.outcome = 'done'
      // A call the host turned away never reached its action: nothing ran, nothing to report.
      else if (TURNED_AWAY.has(outcome.error)) ran.splice(ran.indexOf(run), 1)
      else run.outcome = CUT_OFF.has(outcome.error) ? 'unsure' : 'failed'
      if (outcome.ok) {
        // Photos for the chat go there, never to Claude: it gets a note per photo in their place.
        photo = await handOverChatPhoto(
          outcome.output,
          input.sendPhoto ?? null,
          input.sendAlbum ?? null,
        )
        result = photo.output ?? null
        // Only the rules tool's and the automations tool's own question, each of its one kind,
        // with its buttons built here from its id: no other tool's output can put a button of
        // core's into the chat.
        if (asked !== null) {
          const c = asked.confirm
          confirms.push({ ...c, buttons: ruleChangeButtons(c.id) })
        }
      } else {
        result = toolError(outcome)
      }
    }
    // Valid JSON however long the result: a long one is trimmed, and says so. An outside
    // action's goes inside the outside wrapper, after the trim (#306).
    const trimmed = resultText(result, RESULT_CHARS.get(tool?.action ?? '') ?? MAX_RESULT_CHARS)
    const content = readOutside ? wrapOutside('tool', trimmed) : trimmed
    // Metadata only: arguments, results and photos are the owner's data.
    const sent = photo?.photos ?? []
    const trouble = sent.some((n) => n === 'failed' || n === 'unsure') || photo?.album === 'refused'
    deps.log[trouble ? 'warn' : 'info'](
      {
        tool: call.name,
        ok: !failed,
        ...(kept ? { held: true } : {}),
        // The hold's reason by name, never the outside text (#306).
        ...(kept && why === OUTSIDE_HOLD ? { hold: 'outside' } : {}),
        ...(readOutside ? { outside: true } : {}),
        ms: Math.round(performance.now() - t0),
        inputChars: JSON.stringify(call.input).length,
        resultChars: content.length,
        ...(sent.length === 0 ? {} : { chatPhotos: sent, photoBytes: photo?.bytes }),
        ...(photo?.album == null ? {} : { album: photo.album }),
        ...(photo?.error === undefined ? {} : { err: photo.error }),
      },
      'assistant tool',
    )
    return {
      type: 'tool_result',
      tool_use_id: call.id,
      content,
      ...(failed ? { is_error: true } : {}),
    }
  }

  for (let round = 0; ; round++) {
    if (aborted()) return cancelled(round)
    let reply
    try {
      reply = await deps.ai.converse(
        ASSISTANT_SOURCE,
        {
          model: input.model,
          system: prompt.system,
          tools: prompt.tools,
          toolChoice: round >= TOOL_ROUNDS ? 'none' : 'auto',
          messages,
          maxTokens: settings.model.maxTokens,
          effort: settings.model.effort,
          cache: true,
        },
        signal,
        hear(),
        'chat',
      )
    } catch (err) {
      if (err instanceof ActionError && err.code === 'ai_cap_reached') {
        const text = `⛔ ${err.message}`
        return ran.length === 0
          ? ended({ text, tools: used, rounds: round, usd, stop: 'cap', ran })
          : early('cap', text, round)
      }
      if (aborted()) return cancelled(round)
      // With nothing run there is nothing to report: the caller gets the error, as before.
      if (ran.length === 0) throw err
      if (err instanceof ActionError) return early('error', `⚠️ ${err.message}`, round)
      deps.log.error({ err }, 'assistant turn stopped by an error')
      return early('error', "⚠️ Something went wrong. The details are in core's log.", round)
    }
    usd += reply.usd
    const rounds = round + 1
    if (reply.stopReason === 'refusal') {
      // The API's explanation is for a developer (#1064): the owner gets Silas's own line, and
      // the log the category alone, never the message or the explanation.
      const category = reply.stopDetails?.category ?? null
      deps.log.info({ stop: 'refused', category }, 'assistant turn refused')
      return ended({
        text: refusalText(category),
        tools: used,
        rounds,
        usd,
        stop: 'refused',
        ran,
      })
    }
    const calls = reply.content.filter((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use')
    // A search of the deferred tools (ADR-0058) ran on the API's side: its two blocks are not
    // calls of ours, and the tool it found is called like any other. Counted, never read.
    searches += reply.content.filter(
      (b) => b.type === 'server_tool_use' && TOOL_SEARCH_NAMES.has(b.name),
    ).length
    const missed = reply.content.flatMap((b) =>
      b.type === 'tool_search_tool_result' && b.content.type === 'tool_search_tool_result_error'
        ? [b.content.error_code]
        : [],
    )
    if (missed.length > 0) deps.log.warn({ codes: missed }, 'a search of the deferred tools failed')
    // Claude's turn goes back exactly as it came, thinking blocks and all: a search's blocks
    // too, and its `server_tool_use` gets no result from here (the API refuses one).
    messages.push({ role: 'assistant', content: reply.content })
    // The API paused its own loop of server tools: the same turn sent back goes on. Only a turn
    // that holds a server tool's block can go back with no user message after it.
    const paused =
      reply.stopReason === 'pause_turn' &&
      calls.length === 0 &&
      reply.content.some((b) => b.type === 'server_tool_use')
    if (paused && round < TOOL_ROUNDS) continue
    if (calls.length === 0 || round >= TOOL_ROUNDS) {
      const text = textOf(reply.content) || '(no answer)'
      // A promise to check later is checked now: once, and only while a round may still call
      // a tool and another may answer.
      if (
        calls.length === 0 &&
        !sentBack &&
        reply.stopReason === 'end_turn' &&
        round + 1 < TOOL_ROUNDS &&
        promisesLater(text)
      ) {
        sentBack = true
        deps.log.info({ rounds }, 'the answer promised a later check: sent back to check now')
        messages.push({ role: 'user', content: CHECK_NOW })
        continue
      }
      return ended(
        reply.stopReason === 'max_tokens'
          ? { text: `${text} …(cut short)`, tools: used, rounds, usd, stop: 'cut-short', ran }
          : { text, tools: used, rounds, usd, stop: 'answered', ran },
      )
    }
    if (aborted()) return cancelled(rounds)
    // Parallel calls run together, and their results go back together in one message. A
    // cancelled turn stops waiting for them; they finish by themselves.
    let results
    try {
      results = await abortable(Promise.all(calls.map(runTool)), signal)
    } catch (err) {
      if (aborted()) return cancelled(rounds)
      throw err
    }
    // Between rounds only (ADR-0080): an add of this round lets a confirm of the next one through.
    if (cartAdded.now) cartAdded.before = true
    messages.push({ role: 'user', content: results })
  }
}
