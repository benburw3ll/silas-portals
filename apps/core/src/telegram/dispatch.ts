// What core does with a message or a button press from the allowed chat (ADR-0011, ADR-0014).
// - Plain text: a plugin command that claims the whole message answers it (no AI); anything else
//   goes to the assistant, as /ask does.
// - A photo (#211) is fetched under a size cap and offered to the plugins' photo claims the same
//   way; unclaimed, it goes to the assistant as an image, with "[photo] <caption>" as its words.
//   A claimed one whose reply hands its caption on (#1120: "candid, what should I change") is
//   answered by the assistant too, with the photo, after the portal's reply.
// - A voice note (#212, ADR-0028) becomes text through the AI service, is shown back in one line,
//   and is then handled as typed words (spoken()), never as a command.
// - Core's own commands (`CORE_COMMANDS`) answer first; then plugins' commands. A plain
//   "forget …" that names facts is core's too (#152): a question with buttons, and no AI.
// - A message whose later change it doesn't name, or one sent with /hold, ends as a plan
//   (ADR-0050, ADR-0056, #1002): the changes it names run at once ("tick A, B and C"), and what
//   is held waits in one list message with Save and Cancel, edited in place as the
//   conversation changes it. While it waits, every message in the chat adds to it or takes from
//   it. Its buttons are core's question buttons ("wc:"), so a press runs once.
// - Buttons whose data starts with "wb:" are core's, and carry a command (a plugin's, too).
// - Buttons whose data starts with "wa:" are alerts' (ADR-0015), and go to the alert's plugin.
// - Buttons whose data starts with "wc:" answer core's questions (confirm/service.ts), such as
//   Run again on an update a stop or a crash cut off (#202).
// Any other command or button (such as one from a portal switched off or removed) gets a short
// "unknown" reply. A tool's chat photo goes to the chat before the assistant's answer. A portal
// command's reply, once sent, joins the owner's conversation as a note (#208), so "why?" has
// something to refer to. Silas's answer shows as drafts while it is written (drafts.ts, #210),
// then goes as the reply. Logs record the command's name, how it came and lengths, never the
// text.
//
// Nothing old acts unasked (#86). A message sent more than 5 minutes before it is handled, or a
// press made while core was away, is "late": a question to Silas runs with every call that would
// change something held for a Run button, and a command, a claimed message or a button press is
// asked about first ("This came in 3 h ago: /x. Run it now?"), except a quick log a portal claims
// from a message sent on the owner's day it still is (#1439), which only sets today's value and
// runs. Core's read-only commands (/help, /start, /rules, /memory, /day) and "forget …", which
// only asks, just answer. Claude's failure or a fault answers in plain words, with what still
// works and Try again; a cap with no figure (#1439).
//
// Outside content is data (#306). A voice note's words, a reply's quote, a forwarded message and
// a photo are text the owner didn't type: the turn is told so (`outside`), the words go to Silas
// inside the outside wrapper, and every change it asks for waits for Run and Cancel, as an old
// message's do. Such a turn never joins the chat's waiting list. A forwarded message of any kind
// (words, a photo, a voice note), and one sent through an inline bot, which wrote its words, is
// never a command, a claim or a finding: it only goes to Silas, its caption wrapped too. The owner's own words and the caption of their own photo or note are
// never wrapped. One reply is not outside by itself: a reply to an answer Silas wrote in a turn
// that read no outside text, known by the ids of those messages, which core keeps in memory only
// (a restart forgets them, and a reply to an answer from before it holds its changes again).
import { ActionError, type AiImageType } from '@silas/sdk'
import { z } from 'zod'
import { timedOut } from '../abort.ts'
import type { Assistant } from '../assistant/assistant.ts'
import type { AlbumSender, PhotoSender } from '../assistant/chat-photo.ts'
import { cancelText, earlyEndText, type HeldCall, type ToolRun } from '../assistant/loop.ts'
import { OUTSIDE_MARK, wrapOutside } from '../assistant/outside.ts'
import {
  HELD_KIND,
  HELD_TOO_LONG,
  heldPayload,
  heldWhole,
  OUTSIDE_KIND,
  visible,
} from '../confirm/held.ts'
import {
  DONE_LINE,
  inputText,
  itemWords,
  PLAN_KIND,
  PlanText,
  type Plan,
  type PlanChat,
  type PlanItem,
  type PlanResult,
  type Plans,
} from '../confirm/plan.ts'
import { CANCEL, CONFIRM_CALLBACK, RUN, type ConfirmService } from '../confirm/service.ts'
import type { DailySummary } from '../daily/summary.ts'
import { findingText, MAX_FINDING_CHARS, type FindingsStore } from '../findings/store.ts'
import type { Logger } from '../log.ts'
import type { PluginCommand } from '../plugins/registry.ts'
import { addDays, ago, dayName, isDayKey } from '../time.ts'
import {
  TelegramError,
  type Button,
  type TelegramClient,
  type TgMessage,
  type TgUpdate,
  type TgVoice,
} from './client.ts'
import { automationsReply, type AutomationsDoor } from './automations.ts'
import type { PluginCommands } from './commands.ts'
import { AnswerDrafts, type DraftOptions, type DraftSwitch } from './drafts.ts'
import {
  ALERT_CALLBACK,
  CORE_CALLBACK,
  deliver,
  deliverReply,
  esc,
  head,
  md2html,
  sendPhotoAlbum,
  sendReply,
  split,
  type Reply,
} from './format.ts'
import type { ProposalTelegram } from './proposals.ts'
import { askRuleChange, type TurnConfirm } from '../assistant/rule-change.ts'
import { registerMemoryPick } from '../assistant/memory-forget.ts'
import { forgetReply, forgetWords, memoryReply, type MemoryDoor } from './memory.ts'
import {
  fetchPhoto,
  PHOTO_FAILED_LINE,
  PHOTO_TOO_BIG_LINE,
  photoNote,
  SentPhoto,
} from './photos.ts'
import { fetchCapped } from './download.ts'
import {
  FILE_FAILED_LINE,
  FILE_TOO_BIG_LINE,
  incomingFile,
  MAX_FILE_BYTES,
  type SentFile,
} from './files.ts'
import { capWindow } from '../ai/budget.ts'
import { MAX_VOICE_BYTES, type VoiceSettings } from '../ai/transcribe.ts'
import {
  forClaims,
  VOICE_EMPTY_LINE,
  VOICE_FAILED_LINE,
  VOICE_KIND_LINE,
  VOICE_SETUP_LINE,
  voiceTooLongLine,
  type SentVoice,
} from './voice.ts'

export { CORE_CALLBACK }

/** What the owner is told above the Run and Cancel of a turn that read outside text (#306). */
export const OUTSIDE_LEAD =
  "That carried words you didn't type, so I held what would change something"

/** The same, when the chat's message just before, under ten minutes ago, carried them (#306, #1181). */
export const MEMORY_LEAD =
  "A message just before this one brought in words you didn't type, and this one doesn't name these, so I held what would change something"

/**
 * How many of Silas's own answers a chat's replies are checked against (#306): the ids of the
 * newest ones, in memory only.
 */
export const OWN_ANSWERS_KEPT = 300

/**
 * A finding sent by text (#505): "Clunky: <text>" (any case) or "/finding <text>". Its words, ''
 * when there are none, or null when the message isn't one.
 */
export function findingOf(text: string): string | null {
  const t = text.trim()
  const clunky = /^clunky:([\s\S]*)$/i.exec(t)
  if (clunky !== null) return (clunky[1] ?? '').trim()
  return commandName(t) === '/finding' ? t.replace(/^\S+\s*/, '').trim() : null
}

/** What /day shows for a line whose class the owner keeps off Telegram (#112). */
export const DAY_KEPT = 'kept in the hub'

/** A weekday as /day takes it (#1439): its first three letters, or more of its name. */
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const
const WEEKDAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']

/**
 * The day /day's words ask for (#1439), or null when they name none: nothing or "today" is today,
 * "yesterday" the day before, a weekday ("mon", "Monday") the last one before today, and a day
 * key itself.
 */
export function dayAsked(arg: string, today: string): string | null {
  const words = arg.trim().toLowerCase()
  if (words === '' || words === 'today') return today
  if (words === 'yesterday') return addDays(today, -1)
  const weekday = WEEKDAYS.findIndex(
    (d, i) => words.length >= 3 && d === words.slice(0, 3) && WEEKDAY_NAMES[i]?.startsWith(words),
  )
  if (weekday !== -1) {
    const now = new Date(`${today}T12:00:00Z`).getUTCDay()
    return addDays(today, -(((now - weekday + 6) % 7) + 1))
  }
  return isDayKey(words) ? words : null
}

const SAVED = 'Saved as a finding.'
const FINDING_USAGE =
  'Usage: /finding &lt;text&gt; — or start a message with "Clunky:". Saves a finding about the app.'

/** Core's commands that run a turn or change its chat memory, so they wait their turn (#194). */
const TURN_COMMANDS: ReadonlySet<string> = new Set(['/ask', '/think', '/hold', '/reset'])

/** A plan's buttons under its list message (ADR-0050): core's question buttons for its row. */
export const PLAN_SAVE = 'save'
const PLAN_BUTTONS = [
  { id: PLAN_SAVE, text: '💾 Save' },
  { id: CANCEL, text: '✖ Cancel' },
] as const
/** How much of an item's input a list message shows; shorter when the list is long. */
const PLAN_SHOWN_INPUT = 120
const PLAN_SHORT_INPUT = 40
/** A list message stays one Telegram message, so it can be edited in place. */
const PLAN_MESSAGE_CHARS = 3600
export const PLAN_EMPTY_LINE = '✖ The list is empty now. Nothing was saved.'
/** What a list ends with when it can't be shown whole: it has no Save until it can. */
export const PLAN_TOO_LONG =
  'Too long to show whole in one message, so it has no Save here: tell me what to leave out, or cancel it.'
export const PLAN_CANCELLED_AFTER = '✖ Cancelled. Nothing more was saved.'
/** What a waiting list's message says once /reset cancelled it (#1062): its buttons are gone. */
export const RESET_PLAN_LINE = '✖ Cancelled by /reset. Nothing in it was saved.'
export const RESET_TEXT = '🧹 Conversation memory cleared.'

/** /reset's answer (#1062): as before, or with the waiting list it cancelled. */
export const resetText = (waiting: number | null): string =>
  waiting === null
    ? RESET_TEXT
    : `🧹 Conversation memory cleared, and the waiting list of ${String(waiting)} ${waiting === 1 ? 'change' : 'changes'} was cancelled. Nothing in it was saved.`

const cutTo = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max)}…` : s)

/**
 * An item's line. One of core's own (a rule's change, an automation's: #1054, #293) reads as
 * core's words for it, a problem first, in place of an input that is a spec or an id. Any other
 * shows its portal's line when it has one (#992: a task's title), then its input, which stays.
 */
const planItemLine = (i: PlanItem, max: number, preview = false): string => {
  const text = PlanText.safeParse(i.show).data
  // A change held for outside text (#306) is marked, and in a list with a Save it is never cut:
  // its line and its input show whole, with nothing invisible in them, whatever its line covers.
  const outside = i.outside === true
  const limit = outside && !preview ? Infinity : max
  const shown = (s: string) => (outside ? visible(s) : s)
  let what: string
  if (text !== undefined) {
    // Never cut: these words are all the owner sees of a spec or a rule before the Save. A list
    // they make too long for one message gets no Save (PLAN_TOO_LONG), as any long list does.
    // Headed by core's own heading when it gives one (#1351: "New automation: <title>").
    what = `${esc(i.portalName)} · ${esc(shown(text.title ?? i.label))}: ${esc(shown(text.problem ?? text.lines.join(' · ')))}`
  } else {
    // The portal's line in place of the label (#1117: "Tick Food A"), and the input beside it
    // only when it holds more than the line says.
    const head = `${esc(i.portalName)} · ${esc(shown(cutTo(itemWords(i), limit)))}`
    const input = i.covers === true && !outside ? '' : shown(inputText(i.input, limit))
    what = input === '' ? head : `${head} <code>${esc(input)}</code>`
  }
  if (i.done === true) return `${String(i.n)}. ✅ ${what} (already done)`
  return `${String(i.n)}. ${what}${outside ? ` <i>(${esc(OUTSIDE_MARK)})</i>` : ''}`
}

/**
 * The list message of a waiting plan: a numbered line per item with its portal, label and its
 * input cut short, an item that already ran marked as done. It fits one message: a long list
 * shows shorter inputs. One that still doesn't fit is not `whole`: it shows what fits and says
 * how many more wait, and the door gives it no Save, so nothing unseen ever runs.
 */
export function planListText(plan: Pick<Plan, 'items'>): { text: string; whole: boolean } {
  const waits = plan.items.filter((i) => i.done !== true).length
  const head = `<b>To save</b> (${String(waits)} waiting, nothing of it is saved yet):`
  const foot = 'Save runs what waits. Or tell me what to change: "leave out 2", "add …".'
  for (const max of [PLAN_SHOWN_INPUT, PLAN_SHORT_INPUT]) {
    const text = [head, ...plan.items.map((i) => planItemLine(i, max)), foot].join('\n')
    if (text.length <= PLAN_MESSAGE_CHARS) return { text, whole: true }
  }
  const lines: string[] = []
  let size = head.length + PLAN_TOO_LONG.length + 80
  for (const i of plan.items) {
    const line = planItemLine(i, PLAN_SHORT_INPUT, true)
    if (size + line.length + 1 > PLAN_MESSAGE_CHARS) break
    lines.push(line)
    size += line.length + 1
  }
  const more = plan.items.length - lines.length
  const text = [head, ...lines, `…and ${String(more)} more.`, PLAN_TOO_LONG].join('\n')
  return { text, whole: false }
}

/** What replaces the list after Save: each item's result, in the list's order. */
export function planSavedText(items: readonly PlanItem[], results: readonly PlanResult[]): string {
  const by = new Map(results.map((r) => [r.n, r]))
  const lines = items.map((i) => {
    const portal = esc(i.portalName)
    const what = `${portal} · ${esc(itemWords(i))}`
    if (i.done === true) return `${String(i.n)}. ✅ ${what} (done before)`
    const r = by.get(i.n)
    if (r === undefined) return `${String(i.n)}. ➖ ${what}: left out`
    // What it did, in its own words when it gave them (#1117: "Ticked Food A").
    return r.ok
      ? `${String(i.n)}. ✅ ${r.message === DONE_LINE ? what : `${portal} · ${esc(r.message)}`}`
      : `${String(i.n)}. ⚠️ ${what}: ${esc(r.message)}`
  })
  return ['💾 Saved:', ...lines].join('\n')
}

/** Where alerts' button presses go (alerts/service.ts). */
export interface AlertButtons {
  press(
    chat: number,
    message: TgMessage | undefined,
    data: string,
    signal: AbortSignal,
  ): Promise<void>
  /** The longest a press may take by the alerts' own limits. */
  limitMs?(): number
}

/** How a message reached its handler, for the log. */
type Via = 'text' | 'slash' | 'button' | 'claim' | 'photo' | 'voice' | 'forward'

interface LogName {
  command: string
  via: Via
}

/** How often "typing…" is repeated while the assistant works (Telegram shows it for 5 s). */
const TYPING_EVERY_MS = 4500

const WHERE = 'You can also edit them in the hub: open it from the tray, then Silas.'

/** A rule's buttons under /rules (#290): "wb:rule:<id>:on|off|rm", within Telegram's 64 bytes. */
const RULE_CALLBACK = `${CORE_CALLBACK}rule:`
const RULE_PRESS = /^wb:rule:([\w-]{1,40}):(on|off|rm)$/
const MAX_RULE_BUTTONS = 20

/** A question a tool left (#290): the proposal layout without "Why", and its buttons. */
const confirmReply = (c: TurnConfirm): Reply => ({
  text: [`<b>${esc(c.title)}</b>`, `Change: ${esc(c.change)}`, `<i>${esc(c.detail)}</i>`].join(
    '\n',
  ),
  buttons: c.buttons,
})

/** What still works when Claude doesn't (#1439): the portals' quick logs and /day need no AI. */
export const STILL_WORKS = 'Quick logs and /day still work.'
/** A fault's line (#1439): plain words a phone can act on, and what still works. */
export const FAULT_LINE = `⚠️ Something went wrong on my side. ${STILL_WORKS}`
/** Claude's own failures, which pass (#1439): the line offers Try again. */
const AI_DOWN = new Set(['ai_unavailable', 'ai_rate_limited'])

/**
 * A cap's line (#1439): which budget is used up and when it starts again, in plain words, then
 * what still works. The figures and the caller stay on the hub's Usage page.
 */
export function capLine(message: string): string {
  const window = capWindow(message)
  const used =
    window === 'month'
      ? "This month's AI budget is used up; it starts again on the 1st."
      : window === 'total'
        ? 'The AI budget is used up.'
        : "Today's AI budget is used up; it starts again at midnight."
  return `⛔ ${used} ${STILL_WORKS}`
}

const UNKNOWN_COMMAND = 'Unknown command. /help lists what I can do.'
const UNKNOWN_BUTTON = 'That button no longer works. /help lists what I can do.'

/**
 * /help and /start, headed with the assistant's name from its settings: /day first, then the
 * portals' log commands (`portals`, when any run), then the rest (#1439).
 */
const help = (
  name: string,
  portals: string | null,
) => `<b>${esc(name)}</b>, your coach for focus, routines and habits
Just type what you want; I'll work out which portal it's for. For example:
• turn off the lights · make the living room cozy
• how much has my weight changed this month
• what's left to eat today · did anyone come to the door
• I'm stuck: help me pick one small next step
/day [yesterday, a weekday or YYYY-MM-DD] — how a day went, a line from each portal${portals === null ? '' : `\n\n${portals}`}

<b>More</b>
/think &lt;question&gt; — ask with the larger model
/hold &lt;your day&gt; — I list what I would save first; you save it with one press
/rules — the rules I follow. Say "from now on …" to teach me a new one
/memory [portal] — what I keep about you. Say "remember …" to keep a fact
forget &lt;words&gt; — find a fact to forget; it goes only when you press Forget
/proposals — what I suggest, waiting for your yes
/automations — see your automations and switch them
/finding &lt;text&gt; — save a finding about the app (or start with "Clunky:")
/reset — clear our conversation memory, and cancel a list waiting for Save
/ask &lt;question&gt; — same as just typing
/help — this list`

/** The command's name for the log, never its text: "/plan <change>" is "/plan", text is "ask". */
export const commandName = (text: string): string =>
  !text.startsWith('/')
    ? 'ask'
    : '/' + (/^\/([a-z0-9_]{1,32})(?:@\S*)?(?:\s|$)/i.exec(text)?.[1]?.toLowerCase() ?? '?')

/**
 * Why a message or press is late (#86): a message sent `ageMs` before it was handled, or a press
 * made while core was away (Telegram doesn't say when a button was pressed).
 */
export type Late = { sentAt: Date; ageMs: number } | { sentAt: null; ageMs: null }
export const PRESSED_AWAY: Late = { sentAt: null, ageMs: null }

/** Questions about late commands and alert presses (confirm/service.ts kinds). */
const COMMAND_KIND = 'command'
const ALERT_PRESS_KIND = 'alert-press'
const CommandPayload = z.object({ command: z.string(), arg: z.string() })
const AlertPressPayload = z.object({
  data: z.string(),
  messageId: z.number().nullable(),
  photo: z.boolean(),
})
/** Questions about a photo that came in late (#86, #211): Run fetches it again. */
const PHOTO_KIND = 'photo'
/** Questions about an update a stop or a crash cut off (#202). */
const RERUN_KIND = 'rerun'
/**
 * Questions that run a message again after a fault or Claude's failure (#1439): its words, as it
 * came. One button, Try again; the question expires like any other.
 */
const RETRY_KIND = 'retry'
const RetryPayload = z.object({
  text: z.string(),
  quoted: z.string().optional(),
  /**
   * The quoted message's id (#306): a reply to one of Silas's own answers stays the owner's own
   * words on Try again, while this run still knows that answer. A question kept before the id
   * was has none, and its quote counts as outside text, as it did then.
   */
  quotedId: z.number().int().optional(),
  from: z.enum(['text', 'button', 'forward']),
  /** What core attached for Silas when it came (a proposal after its Edit press, #148). */
  attached: z.string().optional(),
})
const RETRY_BUTTONS = [{ id: RUN, text: '↻ Try again' }] as const
const RerunPayload = z.union([
  // First: the text variant would read a photo's payload as a message with no words. A photo of
  // an album (#678) is never run again alone: its portal was its first photo's caption's.
  z.object({ sentPhoto: SentPhoto, album: z.literal(true).optional() }),
  // A voice note (#212): core keeps neither its audio nor its text, so it is never run again.
  z.object({ voice: z.literal(true) }),
  // A forwarded message (#306) runs again as one: someone else's words, only for Silas.
  z.object({
    text: z.string(),
    quoted: z.string().optional(),
    forwarded: z.literal(true).optional(),
  }),
  AlertPressPayload,
])
/** What a cut-off update was: a message's words (and its quote), a photo, or a press's button. */
export type Rerun = z.output<typeof RerunPayload>

/** How a question names a photo: "a photo" and its caption, if any. */
const photoShown = (p: SentPhoto): string =>
  p.caption === '' ? 'a photo' : `a photo, <code>${esc(clip(p.caption))}</code>`

/** An image for Silas's turn (#211): held in memory for the turn only. */
export interface TurnImage {
  mediaType: AiImageType
  data: Uint8Array
}

/** The message a press was made on, as far as a question kept it. */
const pressedOn = (
  chat: number,
  p: { messageId: number | null; photo: boolean },
): TgMessage | undefined =>
  p.messageId === null
    ? undefined
    : {
        message_id: p.messageId,
        chat: { id: chat, type: 'private' },
        ...(p.photo ? { photo: [] } : {}),
      }

/** How much of a late command a question shows. */
const SHOWN_CHARS = 200
const clip = (s: string): string => (s.length > SHOWN_CHARS ? `${head(s, SHOWN_CHARS)}…` : s)

/** An error's name for the log, never its message. */
const errorName = (err: unknown): string => (err instanceof Error ? err.name : typeof err)

/** The portal command that claimed an album's first photo, and its argument (#678). */
export interface AlbumClaim {
  command: PluginCommand
  arg: string
}

/** An album's first photo (#678): what became of it, and whether a claimed one's reply waits. */
export interface AlbumFirst {
  /** Its portal's claim, or null when none took it (Silas, a finding, too big, failed, late). */
  outcome(claim: AlbumClaim | null): void
  /**
   * A claimed photo's reply: true when the album keeps it for its one reply, unsent here. `now`:
   * it goes at once, as the album's one reply, since Silas's answer to its caption follows it.
   */
  hold(reply: Reply, now: boolean): boolean
}

/** The line an album's one reply ends with when some of its photos couldn't be read (#678). */
export const albumMissedLine = (n: number): string =>
  `${String(n)} photo${n === 1 ? '' : 's'} of that album couldn't be read.`

/** A reply that goes out after the answer; `sent` hears the id of the message it became. */
type SentLater = Reply & { sent?: (messageId: number) => Promise<void> }

/** A Telegram chat as its plan is keyed (ADR-0050). */
const planChat = (chat: number): PlanChat => ({ channel: 'telegram', chat: String(chat) })

/** How a late message or press is introduced. */
const lateLead = (late: Late): string =>
  late.sentAt === null ? 'You pressed this while I was away' : `This came in ${ago(late.ageMs)} ago`

export interface DispatchDeps {
  client: TelegramClient
  assistant: Assistant
  log: Logger
  /** Plugins' commands (ADR-0014); none when not given. */
  commands?: PluginCommands | null
  /** Alerts' buttons (ADR-0015); none when not given. */
  alerts?: AlertButtons | null
  /**
   * Core's questions (#86), which late commands, presses and held calls are asked with. Without
   * them, nothing late runs: the owner is asked to send it again.
   */
  confirms?: ConfirmService | null
  /** The daily summary (#108), which /day prints; without it, /day is unknown. */
  daily?: DailySummary | null
  /**
   * The owner's portal order on the desktop (#1439), which /day's lines follow; without it, the
   * stored order. Read at each /day, so a change on the desktop shows at once.
   */
  portalOrder?: () => Promise<readonly string[]>
  /** The pace of an answer's drafts (#210); tests make it quicker. */
  drafts?: DraftOptions
  /** The proposals inbox's messages and buttons (#148); without it, /proposals is unknown. */
  proposals?: ProposalTelegram | null
  /** The automations (#159), which /automations lists and switches; without them it is unknown. */
  automations?: { door: AutomationsDoor; timeZone: () => string } | null
  /** The owner's findings (#505), which "Clunky:" and /finding save; without them, neither. */
  findings?: FindingsStore | null
  /**
   * The chats' open plans (ADR-0050, #1002): with them and core's questions, a message's second
   * change and a /hold end as one list with Save and Cancel. Without them a message runs as ever.
   */
  plans?: Pick<Plans, 'pressed' | 'cancelled' | 'sent' | 'belongs' | 'open' | 'end'> | null
  /** Silas's memory (#152): /memory and "forget …"; without it, neither. */
  memory?: MemoryDoor | null
}

export class TelegramDispatch {
  readonly #client: TelegramClient
  readonly #assistant: Assistant
  readonly #log: Logger
  readonly #commands: PluginCommands | null
  readonly #alerts: AlertButtons | null
  readonly #confirms: ConfirmService | null
  readonly #daily: DailySummary | null
  readonly #portalOrder: (() => Promise<readonly string[]>) | null
  readonly #drafts: DraftOptions
  readonly #proposals: ProposalTelegram | null
  readonly #automations: { door: AutomationsDoor; timeZone: () => string } | null
  readonly #findings: FindingsStore | null
  readonly #memory: MemoryDoor | null
  readonly #plans: Pick<Plans, 'sent' | 'open' | 'end'>
  /** Whether this door plans (ADR-0050): it has the plans and the questions for their buttons. */
  readonly #planning: boolean
  /** Off once Telegram refuses a draft, until core starts again (#210). */
  readonly #draftSwitch: DraftSwitch = { off: false }
  /**
   * Replies that are Silas's own answer of a turn that read no outside text, in a chat whose
   * memory held none (#306), from the turn's end until they are sent.
   */
  readonly #ownAnswers = new WeakSet<Reply>()
  /**
   * Per chat, the ids of the messages those answers became, the newest OWN_ANSWERS_KEPT: a reply
   * to one of them is not outside text by itself. In memory only, so a restart forgets them and a
   * reply to an older answer holds its changes again.
   */
  readonly #ownSent = new Map<number, Set<number>>()

  constructor(deps: DispatchDeps) {
    this.#client = deps.client
    this.#assistant = deps.assistant
    this.#log = deps.log
    this.#commands = deps.commands ?? null
    this.#alerts = deps.alerts ?? null
    this.#confirms = deps.confirms ?? null
    this.#daily = deps.daily ?? null
    this.#portalOrder = deps.portalOrder ?? null
    this.#drafts = deps.drafts ?? {}
    this.#proposals = deps.proposals ?? null
    // A proposal's Approve, Edit and Decline (#148) are questions of their own kind.
    if (this.#confirms !== null) this.#proposals?.attach(this.#confirms)
    this.#automations = deps.automations ?? null
    this.#findings = deps.findings ?? null
    this.#memory = deps.memory ?? null
    // A fact is forgotten only on a press of the question "forget …" and /memory ask (#152).
    if (this.#memory !== null && this.#confirms !== null) {
      registerMemoryPick(this.#confirms, this.#memory.store, this.#log)
    }
    const plans = deps.plans ?? null
    this.#planning = plans !== null && this.#confirms !== null
    // Never called while this door does not plan.
    this.#plans = plans ?? {
      sent: () => Promise.resolve(),
      open: () => Promise.resolve(null),
      end: () => Promise.resolve(false),
    }
    // Save on a plan's list (ADR-0050): the press claimed the row, so it runs once, with no AI;
    // the message becomes each item's result. Only this chat's own plan runs from here.
    if (plans !== null) {
      this.#confirms?.on(
        PLAN_KIND,
        async (payload, _button, { chat, signal, id }) => {
          const ran = await plans.pressed(payload, planChat(chat), signal, id)
          return ran === null
            ? 'That button no longer works.'
            : planSavedText(ran.items, ran.results)
        },
        PLAN_BUTTONS,
        {
          // A first change that ran before the list is never "nothing ran".
          cancelled: async (payload, chat, id) =>
            (await plans.cancelled(payload, planChat(chat), id))?.ranBefore === true
              ? PLAN_CANCELLED_AFTER
              : undefined,
          // Only the chat the plan belongs to may press it: checked before the row is claimed.
          mine: (payload, chat) => plans.belongs(payload, planChat(chat)),
        },
      )
    }
    // Run on a late command: the command, now, with its answer as a message of its own.
    this.#confirms?.on(COMMAND_KIND, async (payload, _button, { chat, signal }) => {
      const { command, arg } = CommandPayload.parse(payload)
      const t0 = performance.now()
      const name: LogName = { command: commandName(command), via: 'button' }
      try {
        const after: SentLater[] = []
        await this.#send(chat, await this.#run(chat, command, arg, signal, after))
        await this.#sendLater(chat, after)
      } catch (err) {
        await this.#failed(chat, name, err, t0, signal)
      }
      return `▶ Ran <code>${esc(clip(`${command} ${arg}`.trim()))}</code>. The answer is below.`
    })
    // Run on a late alert press: the press, now; the alert's own message shows its answer.
    this.#confirms?.on(ALERT_PRESS_KIND, async (payload, _button, { chat, signal }) => {
      const pressed = AlertPressPayload.parse(payload)
      if (this.#alerts === null) return 'That button no longer works.'
      await this.#alerts.press(chat, pressedOn(chat, pressed), pressed.data, signal)
      return '▶ Pressed it. The alert shows the answer.'
    })
    // Run on a late photo (#86, #211): fetched again and answered now, as if just sent.
    this.#confirms?.on(PHOTO_KIND, async (payload, _button, { chat, signal }) => {
      await this.photo(chat, SentPhoto.parse(payload), signal)
      return '▶ Ran it. The answer is below.'
    })
    // Run again on a cut-off update (#202): the message or the press, now, as if just sent.
    this.#confirms?.on(RERUN_KIND, async (payload, _button, { chat, signal }) => {
      const what = RerunPayload.parse(payload)
      if ('voice' in what) return 'Send it again to run it.'
      if ('sentPhoto' in what) {
        await this.photo(chat, what.sentPhoto, signal)
      } else if ('text' in what) {
        const from = what.forwarded === true ? 'forward' : 'text'
        await this.message(chat, what.text, signal, from, what.quoted)
      } else {
        const message = pressedOn(chat, what)
        const update: TgUpdate = {
          update_id: 0,
          callback_query: {
            id: '',
            data: what.data,
            ...(message === undefined ? {} : { message }),
          },
        }
        await this.callback(chat, update, what.data, signal)
      }
      return '▶ Ran it again. The answer is below.'
    })
    // Try again after a fault or Claude's failure (#1439): the message, now, as if just sent.
    this.#confirms?.on(
      RETRY_KIND,
      async (payload, _button, { chat, signal }) => {
        const { text, quoted, quotedId, from, attached } = RetryPayload.parse(payload)
        // With what core attached then, or nothing: the first try spent its Edit window (#148).
        await this.message(chat, text, signal, from, quoted, null, quotedId, attached ?? null)
        return '↻ Tried again. The answer is below.'
      },
      RETRY_BUTTONS,
    )
  }

  /**
   * An update a stop or a crash cut off midway (#202). It never runs again by itself: the owner
   * is told what it was, that its answer may have reached them, and what its action calls came
   * to, with a button to run it again. A press of one of core's questions gets no button: the
   * question was claimed by that press, so it can't run again (#86); the owner asks anew.
   * `update` keys the question, so a report sent again after another crash reuses it.
   */
  async cutOff(chat: number, what: Rerun, ran: readonly ToolRun[], update: number): Promise<void> {
    let shown = 'a button you pressed'
    if ('sentPhoto' in what) shown = photoShown(what.sentPhoto)
    else if ('voice' in what) shown = 'a voice note'
    else if ('text' in what) shown = `<code>${esc(clip(what.text))}</code>`
    else if (what.data.startsWith(CORE_CALLBACK))
      shown = `<code>${esc(clip(what.data.slice(CORE_CALLBACK.length)))}</code>`
    const why = `⚠️ I was stopped while answering ${shown}. My answer may or may not have reached you.`
    // Labels are the portals' own words: escaped, like everything in an HTML reply.
    const text = earlyEndText(
      why,
      ran.map((r) => ({ ...r, label: esc(r.label) })),
    )
    const wrote = ran.filter((r) => r.writes && r.outcome !== 'failed').length
    this.#log.info({ ran: ran.length, wrote }, 'told the owner about a cut-off update')
    const claimed = 'data' in what && what.data.startsWith(CONFIRM_CALLBACK)
    // A voice note has nothing to run again with: core kept neither its audio nor its text. An
    // album's photo (#678) would go by its own caption alone, not its album's.
    const album = 'sentPhoto' in what && what.album === true
    if (this.#confirms === null || claimed || 'voice' in what || album) {
      const again = claimed
        ? 'Ask me again if you still want it.'
        : album
          ? "Send it again with the album's caption to run it."
          : 'Send it again to run it.'
      await deliver(this.#client, chat, { text: `${text}\n${again}` }, this.#log)
      return
    }
    const buttons = await this.#confirms.ask(RERUN_KIND, { ...what, update }, { reuse: true })
    const repeat = wrote > 0 ? ' Running it again may repeat the changes above.' : ''
    await deliver(
      this.#client,
      chat,
      { text: `${text}\nRun it again?${repeat}`, buttons },
      this.#log,
    )
  }

  /** Drops old questions (#86). Never throws. */
  async prune(): Promise<void> {
    await this.#confirms?.prune()
  }

  /** What the assistant is called now (its settings), for the replies core writes itself. */
  assistantName(): string {
    return this.#assistant.store.get().name
  }

  /** How long one turn may run (the assistant's `turnSeconds`), read afresh for each turn. */
  turnMs(): number {
    return this.#assistant.store.get().limits.turnSeconds * 1000
  }

  /**
   * Whether a message may run an assistant turn or touch its chat memory. Those wait their turn,
   * one at a time, under the turn's deadline. Everything else is answered at once (#194): core's
   * own commands, and plugins' commands under their own time limits. A plugin command may still
   * call AI (ctx.ai, reserved against the caps up front), but it is no assistant turn and keeps
   * no chat memory. A plain message may be a plugin's claim, but only the plugins can say, so it
   * waits its turn too.
   */
  needsTurn(text: string): boolean {
    const t = text.trim()
    // A finding touches no chat memory and calls no AI: saved at once (#505).
    if (this.#findings !== null && findingOf(t) !== null) return false
    return !t.startsWith('/') || TURN_COMMANDS.has(commandName(t))
  }

  /**
   * The same for a button: one of core's that carries such a command, or any answer to core's
   * questions (#86), whose Run may reset chat memory, ask Silas or run Silas's held calls, so
   * never beside a turn. Alerts' buttons don't.
   */
  buttonNeedsTurn(data: string): boolean {
    if (data.startsWith(CONFIRM_CALLBACK)) return true
    return data.startsWith(CORE_CALLBACK) && this.needsTurn(data.slice(CORE_CALLBACK.length))
  }

  /** The longest a command that doesn't wait its turn may take: a plugin's own limit, else 0. */
  limitMs(text: string): number {
    const name = commandName(text.trim()).slice(1)
    return this.#commands?.find(name)?.def.timeoutMs ?? 0
  }

  /** The same for a button: its command's limit, or the alerts' for one of theirs. */
  buttonLimitMs(data: string): number {
    if (data.startsWith(CORE_CALLBACK)) return this.limitMs(data.slice(CORE_CALLBACK.length))
    return data.startsWith(ALERT_CALLBACK) ? (this.#alerts?.limitMs?.() ?? 0) : 0
  }

  /**
   * A text message from the allowed chat, or the command a button carries. `late` when it was
   * sent over 5 minutes ago, or pressed while core was away (#86). `forward`: a forwarded
   * message (#306), someone else's words, which only go to Silas, wrapped as outside text.
   */
  async message(
    chat: number,
    text: string,
    signal: AbortSignal,
    from: 'text' | 'button' | 'forward' = 'text',
    /** The words of the message this one replies to, as context for Silas (#196). */
    quoted?: string,
    late: Late | null = null,
    /** That message's id (#306): a reply to one of Silas's own answers is not outside text. */
    quotedId?: number,
    /**
     * Try again's (#1439): what core attached when the message first came, or null for nothing.
     * A message run again isn't the owner's next one, so it takes no Edit window (#148).
     */
    retried?: string | null,
  ): Promise<void> {
    const t0 = performance.now()
    const name: LogName =
      from === 'forward'
        ? { command: 'ask', via: 'forward' }
        : {
            command: commandName(text),
            via: from === 'button' ? 'button' : text.trim().startsWith('/') ? 'slash' : 'text',
          }
    let reply: Reply
    // Messages that go after the reply: an old question's held calls, with their buttons.
    const after: SentLater[] = []
    // What core attaches for Silas: kept for Try again, since the window it came from is spent.
    let attached: string | undefined
    try {
      if (from === 'forward') {
        // Never a command, a claim or a finding: someone else's words are only read (#306).
        const words = wrapOutside('quote', text.trim())
        const outside = true
        reply = await this.#ask(
          chat,
          words,
          signal,
          quoted,
          false,
          late,
          after,
          undefined,
          false,
          false,
          outside,
        )
      } else {
        // The words after an Edit press (#148) go to Silas with the proposal attached; any next
        // message ends the window, and a command keeps its own meaning.
        const edit =
          retried !== undefined
            ? retried
            : from === 'text'
              ? await this.#proposals?.takeEdit(chat)
              : null
        // The proposal is core's own text: it goes beside a reply's quote, never as one (#306).
        attached = typeof edit === 'string' && !text.trim().startsWith('/') ? edit : undefined
        // A reply's quote is text the owner didn't type now (#306), unless it is one of Silas's
        // own answers of a turn that read none. An id core doesn't know stays outside.
        const outside = quoted !== undefined && !this.#ownAnswer(chat, quotedId)
        reply = await this.#command(
          chat,
          text,
          signal,
          name,
          quoted,
          late,
          after,
          outside,
          attached,
        )
      }
    } catch (err) {
      // Try again runs the message as just sent, so a late one never gets it: nothing old acts
      // unasked (#86), and the owner sends it again if they still want it.
      await this.#failed(
        chat,
        name,
        err,
        t0,
        signal,
        late === null
          ? {
              text,
              from,
              ...(quoted === undefined ? {} : { quoted }),
              ...(quotedId === undefined ? {} : { quotedId }),
              ...(attached === undefined ? {} : { attached }),
            }
          : undefined,
      )
      return
    }
    // Whatever the send comes to, the command ran: a reply that can't go out is never a reason to
    // run it again, and deliver logs it.
    const sent = await this.#send(chat, reply)
    await this.#sendLater(chat, after)
    this.#log.info(
      {
        ...name,
        ok: true,
        sent,
        ms: Math.round(performance.now() - t0),
        inChars: text.length,
        ...(late === null ? {} : { lateMs: late.ageMs ?? 'away' }),
      },
      'telegram message',
    )
  }

  /**
   * A photo from the allowed chat (#211). It is fetched under the size cap (one line when it is
   * over it or can't be fetched), offered with its caption to the portals' photo claims (no AI),
   * and otherwise goes to Silas as an image, its cost reserved against the caps like any call.
   * It is held in memory only: a portal that claims it may keep it with ctx.blobs; chat memory
   * keeps "[photo] <caption>". A late one (#86) isn't fetched: the owner is asked first.
   * `album`: it is an album's first photo (#678), told what became of it; a claimed one's reply
   * may wait for the album's one reply.
   */
  async photo(
    chat: number,
    sent: SentPhoto,
    signal: AbortSignal,
    late: Late | null = null,
    album?: AlbumFirst,
  ): Promise<void> {
    const t0 = performance.now()
    const name: LogName = { command: 'photo', via: 'photo' }
    const after: SentLater[] = []
    const got: { bytes: number; claim: AlbumClaim | null; image: TurnImage | null } = {
      bytes: 0,
      claim: null,
      image: null,
    }
    let reply: Reply
    try {
      // The owner's own photo is their next message too: it ends an Edit press's window (#148),
      // and carries no proposal. A forwarded one is someone else's and ends none.
      if (sent.forwarded !== true) await this.#proposals?.takeEdit(chat)
      reply = await this.#photo(chat, sent, signal, name, late, after, got)
    } catch (err) {
      // A claim stands though its run failed: the album's other photos still go to its portal.
      album?.outcome(got.claim)
      await this.#failed(chat, name, err, t0, signal)
      return
    }
    album?.outcome(got.claim)
    // A claimed photo whose caption asked something (#1120): its portal saved it, and Silas
    // answers after its reply, on the owner's own caption: a portal says yes, never what to ask.
    const { ask, ...shown } = reply
    const caption = sent.caption.trim()
    const asks =
      got.claim !== null && got.image !== null && ask === true && caption !== '' ? caption : null
    // Never held when it asks: the turn below may outlast core, and the reply must lead it.
    const held = got.claim !== null && album?.hold(shown, asks !== null) === true
    const landed = held ? false : await this.#send(chat, shown)
    await this.#sendLater(chat, after)
    this.#log.info(
      {
        ...name,
        ok: true,
        sent: landed,
        ...(held ? { held } : {}),
        ...(asks === null ? {} : { asks: true }),
        ms: Math.round(performance.now() - t0),
        bytes: got.bytes,
        inChars: sent.caption.length,
        ...(late === null ? {} : { lateMs: late.ageMs ?? 'away' }),
      },
      'telegram photo',
    )
    if (asks !== null && got.image !== null) await this.#askToo(chat, asks, got.image, sent, signal)
  }

  /**
   * One assistant turn with a claimed photo and the caption's question (#1120), after its portal's
   * reply: an AI call under the caps like any question, and answered as one. Never throws.
   */
  async #askToo(
    chat: number,
    question: string,
    image: TurnImage,
    sent: SentPhoto,
    signal: AbortSignal,
  ): Promise<void> {
    const t0 = performance.now()
    const name: LogName = { command: 'photo', via: 'photo' }
    const after: SentLater[] = []
    try {
      const answer = await this.#ask(
        chat,
        photoNote(question),
        signal,
        sent.quoted,
        false,
        null,
        after,
        image,
      )
      await this.#send(chat, answer)
      await this.#sendLater(chat, after)
    } catch (err) {
      await this.#failed(chat, name, err, t0, signal)
    }
  }

  /**
   * A later photo of an album whose first a portal claimed (#678): fetched under the size cap and
   * run on the same command with the first's argument, with no claim of its own and no AI. Its
   * own caption goes with it as is. Nothing is sent: the album's one reply is the caller's. Null
   * when it couldn't be read or its run failed. Never throws.
   */
  async albumPhoto(sent: SentPhoto, claim: AlbumClaim, signal: AbortSignal): Promise<Reply | null> {
    const t0 = performance.now()
    const name = { command: `/${claim.command.def.command}`, via: 'album' }
    const commands = this.#commands
    try {
      const fetched = await fetchPhoto(this.#client, sent.sizes, signal)
      if (!fetched.ok) {
        const error = fetched.why === 'failed' ? errorName(fetched.error) : undefined
        this.#log.info({ ...name, ok: false, why: fetched.why, error }, 'telegram photo declined')
        return null
      }
      if (commands === null) return null
      const photo = { ...fetched.photo, caption: sent.caption }
      await commands.keepPhoto(photo, signal)
      const reply = await commands.runPhoto(claim.command, claim.arg, photo, signal)
      const ms = Math.round(performance.now() - t0)
      this.#log.info({ ...name, ok: true, ms, bytes: photo.data.length }, 'telegram photo')
      return reply
    } catch (err) {
      // Its name and code only: a portal's error may carry a row's data.
      const code = err instanceof ActionError ? err.code : undefined
      const ms = Math.round(performance.now() - t0)
      this.#log.info({ ...name, ok: false, error: errorName(err), code, ms }, 'telegram photo')
      return null
    }
  }

  /**
   * A later photo of an album no portal claimed (#678): Silas reads only an album's first, but
   * the portals that keep photos get every one (ADR-0041). Fetched under the size cap and kept;
   * nothing is answered. Never throws.
   */
  async keepOnly(sent: SentPhoto, signal: AbortSignal): Promise<void> {
    const commands = this.#commands
    if (commands?.keepsPhotos() !== true) return
    try {
      const fetched = await fetchPhoto(this.#client, sent.sizes, signal)
      if (!fetched.ok) {
        const error = fetched.why === 'failed' ? errorName(fetched.error) : undefined
        const name = { command: 'photo', via: 'album' }
        this.#log.info({ ...name, ok: false, why: fetched.why, error }, 'telegram photo declined')
        return
      }
      await commands.keepPhoto({ ...fetched.photo, caption: sent.caption }, signal)
    } catch (err) {
      this.#log.info(
        { command: 'photo', via: 'album', ok: false, error: errorName(err) },
        'telegram photo',
      )
    }
  }

  /**
   * An album's one reply (#678): the last reply its portal gave, with one line when some of its
   * photos couldn't be read; the line alone when none could.
   */
  async albumReply(chat: number, reply: Reply | null, missed: number): Promise<void> {
    if (reply === null && missed === 0) return
    const line = missed === 0 ? null : albumMissedLine(missed)
    const text = [reply?.text ?? '', line ?? ''].filter((s) => s !== '').join('\n')
    await this.#send(chat, { ...(reply ?? {}), text })
  }

  /** A late photo, kept by the portals that keep photos before the owner is asked (ADR-0041). */
  async #keepLate(sent: SentPhoto, signal: AbortSignal): Promise<void> {
    const commands = this.#commands
    if (commands?.keepsPhotos() !== true) return
    const fetched = await fetchPhoto(this.#client, sent.sizes, signal)
    if (fetched.ok) await commands.keepPhoto({ ...fetched.photo, caption: sent.caption }, signal)
  }

  async #photo(
    chat: number,
    sent: SentPhoto,
    signal: AbortSignal,
    name: LogName,
    late: Late | null,
    after: SentLater[],
    got: { bytes: number; claim: AlbumClaim | null; image: TurnImage | null },
  ): Promise<Reply> {
    // A forwarded photo (#306) is someone else's, caption and all: never a finding, a claim or a
    // command. It is kept as every photo is (ADR-0041), and then only Silas reads it.
    const forwarded = sent.forwarded === true
    // A finding in the caption (#505) is saved as typed words, before anything is fetched: the
    // photo isn't kept, and no claim or Silas sees it.
    const finding = this.#findings === null || forwarded ? null : findingOf(sent.caption)
    if (finding !== null) {
      name.command = '/finding'
      const reply = await this.#saveFinding(finding, late, chat)
      return reply.text === SAVED ? { text: `${SAVED} The photo wasn't kept.` } : reply
    }
    if (late !== null) {
      // Nothing old acts unasked, and nothing is paid for until the owner says so. The portals
      // that keep photos get it at once (ADR-0041): keeping acts on nothing else.
      await this.#keepLate(sent, signal)
      const what = `${lateLead(late)}: ${photoShown(sent)}.`
      if (this.#confirms === null) return { text: `${what} Send it again to run it.` }
      const buttons = await this.#confirms.ask(PHOTO_KIND, sent)
      return { text: `${what} Run it now?`, buttons }
    }
    const fetched = await fetchPhoto(this.#client, sent.sizes, signal)
    if (!fetched.ok) {
      // The error's name only: never a URL, which holds the bot token.
      const error = fetched.why === 'failed' ? errorName(fetched.error) : undefined
      this.#log.info({ ...name, ok: false, why: fetched.why, error }, 'telegram photo declined')
      return { text: fetched.why === 'too-big' ? PHOTO_TOO_BIG_LINE : PHOTO_FAILED_LINE }
    }
    got.bytes = fetched.photo.data.length
    const photo = { ...fetched.photo, caption: sent.caption }
    const commands = this.#commands
    // Every photo is kept by the portals that keep photos, before any claim (ADR-0041).
    await commands?.keepPhoto(photo, signal)
    // A portal that takes photos answers it, at no AI cost (ADR-0014).
    const claimed = commands === null || forwarded ? null : await commands.claimPhoto(photo, signal)
    if (commands !== null && claimed !== null) {
      name.command = `/${claimed.command.def.command}`
      name.via = 'claim'
      got.claim = claimed
      // Kept for a question its caption asks Silas too (#1120); this turn only.
      got.image = { mediaType: photo.mediaType, data: photo.data }
      return await commands.runPhoto(claimed.command, claimed.arg, photo, signal)
    }
    if (forwarded) {
      name.via = 'forward'
      const theirs = sent.caption === '' ? '' : wrapOutside('quote', sent.caption)
      const seen = { mediaType: photo.mediaType, data: photo.data }
      return await this.#ask(chat, photoNote(theirs), signal, sent.quoted, false, null, after, seen)
    }
    // The caption may still be a portal's keyword or a command, as it was before photos were
    // read (#196): those answer as typed, for free; the portals that keep photos have it already
    // (ADR-0041). /ask and /think take the photo to Silas.
    const words = sent.caption
    let said = words
    let think = false
    if (words.startsWith('/')) {
      const cmd = commandName(words)
      if (cmd !== '/ask' && cmd !== '/think') {
        name.command = cmd
        name.via = 'slash'
        // A photo keeps no id of the message it quotes, so a quote here is outside text (#306)
        // even when it is one of Silas's own answers: its changes wait for Run.
        const quotes = sent.quoted !== undefined
        return await this.#command(chat, words, signal, name, sent.quoted, null, after, quotes)
      }
      think = cmd === '/think'
      said = words.replace(/^\S+\s*/, '')
    } else if (commands !== null && words !== '') {
      const byText = await commands.claim(words, signal)
      if (byText !== null) {
        name.command = `/${byText.command.def.command}`
        name.via = 'claim'
        return await commands.run(byText.command, byText.arg, signal)
      }
    }
    const image = { mediaType: photo.mediaType, data: photo.data }
    return await this.#ask(chat, photoNote(said), signal, sent.quoted, think, null, after, image)
  }

  /** Whether a portal keeps videos and files (ADR-0078): only then is one fetched at all. */
  keepsFiles(): boolean {
    return this.#commands?.keepsFiles() === true
  }

  /**
   * A video or file from the allowed chat, while a portal keeps them (ADR-0078): fetched under
   * MAX_FILE_BYTES and handed to that portal, whose one line is the reply. Forwarded or late, it
   * is kept all the same: keeping acts on nothing else. No claim, no Silas and no AI see it; its
   * caption stays with the file.
   */
  async file(chat: number, sent: SentFile, signal: AbortSignal): Promise<void> {
    const t0 = performance.now()
    const name = { command: 'file', via: sent.kind }
    const say = async (text: string) => {
      await deliver(this.#client, chat, { text }, this.#log)
    }
    const commands = this.#commands
    if (commands === null) return
    const fetched = await fetchCapped(
      this.#client,
      sent.file.file_id,
      sent.file.file_size,
      MAX_FILE_BYTES,
      signal,
    )
    const ms = () => Math.round(performance.now() - t0)
    if (!fetched.ok) {
      const error = fetched.why === 'failed' ? errorName(fetched.error) : undefined
      this.#log.info({ ...name, ok: false, why: fetched.why, error, ms: ms() }, 'telegram file')
      await say(fetched.why === 'too-big' ? FILE_TOO_BIG_LINE : FILE_FAILED_LINE)
      return
    }
    const line = await commands.keepFile(incomingFile(sent, fetched.data), signal)
    this.#log.info(
      { ...name, ok: line !== null, bytes: fetched.data.length, ms: ms() },
      'telegram file',
    )
    await say(line ?? FILE_FAILED_LINE)
  }

  /**
   * A voice note from the allowed chat (#212, ADR-0028). While voice notes are off, nothing is
   * fetched: a caption runs as typed, as before, or the owner gets the setup line. Otherwise a
   * note that isn't OGG, or is over the home's length or MAX_VOICE_BYTES, gets one line before
   * anything is fetched; then it is downloaded under the size cap, turned into text through the
   * AI service (reserved against the caps and recorded), shown back in one quiet line, and
   * handled as typed words by spoken(). A late one (#86) is transcribed, which changes nothing,
   * and then handled as a late typed message. The audio is never kept.
   */
  async voice(
    chat: number,
    sent: SentVoice,
    signal: AbortSignal,
    late: Late | null = null,
  ): Promise<void> {
    const t0 = performance.now()
    const name: LogName = { command: 'voice', via: 'voice' }
    const say = async (text: string, why: string) => {
      this.#log.info(
        { ...name, ok: false, why, ms: Math.round(performance.now() - t0) },
        'telegram voice',
      )
      await deliver(this.#client, chat, { text }, this.#log)
    }
    const settings = await this.#assistant.ai.voiceSettings()
    if (settings.transcriber === 'off') {
      if (sent.caption !== '') {
        // A forwarded note's caption is someone else's too (#306): only Silas reads it.
        const from = sent.forwarded === true ? 'forward' : 'text'
        await this.message(chat, sent.caption, signal, from, sent.quoted, late)
        return
      }
      await say(VOICE_SETUP_LINE, 'off')
      return
    }
    const typing = () => {
      this.#client.sendChatAction(chat, 'typing').catch(() => undefined)
    }
    typing()
    const timer = setInterval(typing, TYPING_EVERY_MS)
    let heard: { text: string } | { line: string; why: string }
    try {
      heard = await this.#hear(sent.voice, settings, signal)
    } catch (err) {
      // A stop, the turn's deadline or the caps' refusal: each says so in its own words.
      await this.#failed(chat, name, err, t0, signal)
      return
    } finally {
      clearInterval(timer)
    }
    if ('line' in heard) {
      await say(heard.line, heard.why)
      return
    }
    const { text } = heard
    // What was heard, before anything acts on it: the transcriber's words, quietly.
    await deliver(this.#client, chat, { text: `🎤 ${esc(text)}` }, this.#log, { silent: true })
    await this.spoken(chat, text, signal, sent.quoted, late, sent.caption, sent.forwarded === true)
  }

  /**
   * A note's text, or the one line the owner gets instead (#212): checked before anything is
   * fetched, downloaded under the cap, then transcribed. Throws only an abort or the caps'
   * refusal, which the caller answers in their own words.
   */
  async #hear(
    v: TgVoice | null,
    settings: VoiceSettings,
    signal: AbortSignal,
  ): Promise<{ text: string } | { line: string; why: string }> {
    const tooLong = (why: string) => ({ line: voiceTooLongLine(settings.maxSeconds), why })
    if (v?.duration === undefined) return { line: VOICE_FAILED_LINE, why: 'unreadable' }
    if (v.mime_type !== undefined && v.mime_type !== 'audio/ogg') {
      return { line: VOICE_KIND_LINE, why: 'kind' }
    }
    if (v.duration > settings.maxSeconds || (v.file_size ?? 0) > MAX_VOICE_BYTES) {
      return tooLong('too-long')
    }
    const fetched = await fetchCapped(this.#client, v.file_id, v.file_size, MAX_VOICE_BYTES, signal)
    if (!fetched.ok) {
      return fetched.why === 'too-big'
        ? tooLong('too-big')
        : { line: VOICE_FAILED_LINE, why: `download: ${errorName(fetched.error)}` }
    }
    try {
      const audio = { data: fetched.data, mediaType: 'audio/ogg' as const, seconds: v.duration }
      const text = (await this.#assistant.ai.transcribe('voice', audio, signal)).text.trim()
      return text === '' ? { line: VOICE_EMPTY_LINE, why: 'no-words' } : { text }
    } catch (err) {
      if (signal.aborted || (err instanceof ActionError && err.code === 'ai_cap_reached')) throw err
      const code = err instanceof ActionError ? err.code : errorName(err)
      if (code === 'voice_not_set_up') return { line: VOICE_SETUP_LINE, why: code }
      if (code === 'voice_too_long') return tooLong(code)
      return { line: VOICE_FAILED_LINE, why: code }
    }
  }

  /**
   * Spoken words, handled as a typed message would be, but never as a command (#212): a portal's
   * claim first (it sees them, after the caption, without their last full stop, question or
   * exclamation mark), then Silas, told they were spoken. The words are outside text (#306): a
   * voice note can catch other voices, so Silas gets them wrapped, after the owner's own caption,
   * and every change waits for Run. A late one is asked about, or its changes held, as typed words.
   */
  async spoken(
    chat: number,
    text: string,
    signal: AbortSignal,
    quoted?: string,
    late: Late | null = null,
    /** The note's caption: the owner's own words, which go first and are never wrapped. */
    caption = '',
    /**
     * The note was forwarded (#306): someone else's, so no portal's claim sees it, and its
     * caption is someone else's too and goes to Silas wrapped.
     */
    forwarded = false,
  ): Promise<void> {
    const t0 = performance.now()
    const name: LogName = { command: 'ask', via: 'voice' }
    const after: SentLater[] = []
    // A caption goes first, both as plain words: a command in it doesn't run.
    const words = caption === '' ? text : `${caption}\n${text}`
    let reply: Reply
    try {
      // The owner's own note answers an Edit press as typed words do (#148): the proposal goes to
      // Silas with it, and the window ends. A forwarded one is someone else's and takes none.
      const edit = forwarded ? null : await this.#proposals?.takeEdit(chat)
      const attached = typeof edit === 'string' ? edit : undefined
      const commands = this.#commands
      const said = forClaims(words)
      const claimed = commands === null || forwarded ? null : await commands.claim(said, signal)
      if (commands !== null && claimed !== null) {
        name.command = `/${claimed.command.def.command}`
        name.via = 'claim'
        reply =
          late === null || this.#sentToday(late)
            ? await commands.run(claimed.command, claimed.arg, signal)
            : await this.#askFirst(`/${claimed.command.def.command}`, claimed.arg, said, late)
      } else {
        const heard = wrapOutside('transcript', text)
        const first = forwarded && caption !== '' ? wrapOutside('quote', caption) : caption
        reply = await this.#ask(
          chat,
          first === '' ? heard : `${first}\n${heard}`,
          signal,
          quoted,
          false,
          late,
          after,
          undefined,
          true,
          false,
          false,
          attached,
        )
      }
    } catch (err) {
      await this.#failed(chat, name, err, t0, signal)
      return
    }
    const landed = await this.#send(chat, reply)
    await this.#sendLater(chat, after)
    this.#log.info(
      {
        ...name,
        ok: true,
        sent: landed,
        ms: Math.round(performance.now() - t0),
        inChars: words.length,
        ...(late === null ? {} : { lateMs: late.ageMs ?? 'away' }),
      },
      'telegram voice',
    )
  }

  /**
   * A button press in the allowed chat. The service answered the press when it arrived, so the
   * button stopped spinning; this runs what it asks for. A press made while core was away
   * (`late`, #86) runs nothing until the owner says so again.
   */
  async callback(
    chat: number,
    update: TgUpdate,
    data: string,
    signal: AbortSignal,
    late = false,
  ): Promise<void> {
    const message = update.callback_query?.message
    if (data.startsWith(RULE_CALLBACK)) {
      const t0 = performance.now()
      try {
        await this.#rulePress(chat, message, data, late)
      } catch (err) {
        await this.#failed(chat, { command: 'rule', via: 'button' }, err, t0, signal)
      }
      return
    }
    if (data.startsWith(CORE_CALLBACK)) {
      // Core's own buttons, and plugins', carry a command: "wb:/rules".
      const command = data.slice(CORE_CALLBACK.length)
      await this.message(chat, command, signal, 'button', undefined, late ? PRESSED_AWAY : null)
      return
    }
    if (data.startsWith(CONFIRM_CALLBACK) && this.#confirms !== null) {
      const t0 = performance.now()
      try {
        await this.#confirms.press(chat, message, data, signal, late)
      } catch (err) {
        await this.#failed(chat, { command: 'confirm', via: 'button' }, err, t0, signal)
      }
      return
    }
    if (data.startsWith(ALERT_CALLBACK) && this.#alerts !== null) {
      const t0 = performance.now()
      try {
        if (late) await this.#askAlertPress(chat, message, data)
        else await this.#alerts.press(chat, message, data, signal)
      } catch (err) {
        await this.#failed(chat, { command: 'alert', via: 'button' }, err, t0, signal)
      }
      return
    }
    // No one's button now, such as one from a portal switched off or removed.
    this.#log.info({ button: data.split(':')[0] }, 'unknown telegram button')
    await deliver(this.#client, chat, { text: UNKNOWN_BUTTON }, this.#log)
  }

  async #command(
    chat: number,
    text: string,
    signal: AbortSignal,
    name: LogName,
    quoted: string | undefined,
    late: Late | null,
    after: SentLater[],
    /** The message carries text the owner didn't type (#306): a turn holds its changes. */
    outside = false,
    /** What core attaches for Silas (a proposal after its Edit press): never outside text. */
    attached?: string,
  ): Promise<Reply> {
    const trimmed = text.trim()
    const commands = this.#commands
    // A finding (#505) is saved before any portal's claim or Silas sees it, with no AI.
    const finding = this.#findings === null ? null : findingOf(trimmed)
    if (finding !== null) {
      name.command = '/finding'
      return await this.#saveFinding(finding, late, chat)
    }
    if (!trimmed.startsWith('/')) {
      // "forget …" (#152): the facts it names, found by keyword with no AI, before any portal's
      // claim or Silas. Words after an Edit press are the proposal's; no match goes on as ever.
      const forgot = attached === undefined ? await this.#forget(trimmed) : null
      if (forgot !== null) {
        name.command = 'forget'
        return forgot
      }
      // A plugin may take the whole message (a keyword of its own), so it never costs AI.
      const claimed = commands === null ? null : await commands.claim(trimmed, signal)
      if (commands !== null && claimed !== null) {
        name.command = `/${claimed.command.def.command}`
        name.via = 'claim'
        if (late !== null && !this.#sentToday(late)) {
          return await this.#askFirst(`/${claimed.command.def.command}`, claimed.arg, trimmed, late)
        }
        return await commands.run(claimed.command, claimed.arg, signal)
      }
      return await this.#ask(
        chat,
        trimmed,
        signal,
        quoted,
        false,
        late,
        after,
        undefined,
        false,
        false,
        outside,
        attached,
      )
    }
    const first = /^\S+/.exec(trimmed)?.[0] ?? ''
    const cmd = first.toLowerCase().replace(/@.*$/, '')
    // The text after the command as typed, line breaks and all: a multi-line /plan or /ask.
    const arg = trimmed.slice(first.length).trim()
    switch (cmd) {
      case '/start':
      case '/help': {
        return { text: help(this.assistantName(), commands?.help() ?? null) }
      }
      case '/ask':
      case '/think':
      case '/hold':
        if (arg === '') {
          return {
            text:
              cmd === '/ask'
                ? 'Usage: /ask &lt;question&gt; — or just type a question.'
                : cmd === '/think'
                  ? 'Usage: /think &lt;question&gt; — asks with the larger model.'
                  : 'Usage: /hold &lt;your day&gt; — I list what I would save, and you save it with one press.',
          }
        }
        // A press has no time to show Silas, so it is asked about like any other command.
        if (late?.sentAt === null) return await this.#askFirst(cmd, arg, trimmed, late)
        // /hold holds every change of its turn; a late one stays #86's, with Run and Cancel.
        return await this.#ask(
          chat,
          arg,
          signal,
          quoted,
          cmd === '/think',
          late,
          after,
          undefined,
          false,
          cmd === '/hold',
          outside,
        )
      case '/reset':
        if (late !== null) return await this.#askFirst(cmd, arg, trimmed, late)
        return await this.#run(chat, cmd, arg, signal)
      case '/rules':
        return this.#rules()
      // No AI, and nothing is forgotten here: a Forget button only asks (#152).
      case '/memory':
        if (this.#memory === null) return { text: UNKNOWN_COMMAND }
        return await memoryReply(this.#memory, this.#confirms, arg)
      case '/proposals': {
        if (this.#proposals === null) return await this.#run(chat, cmd, arg, signal)
        const [first, ...rest] = await this.#proposals.list()
        after.push(...rest)
        return first ?? { text: '' }
      }
      case '/day':
        if (this.#daily !== null) return await this.#day(this.#daily, arg)
        return await this.#run(chat, cmd, arg, signal)
      case '/automations':
        // A switch pressed while core was away is asked about first; the list is just shown.
        if (late !== null && arg.trim() !== '' && this.#automations !== null) {
          return await this.#askFirst(cmd, arg, trimmed, late)
        }
        return await this.#run(chat, cmd, arg, signal)
      default: {
        if (late !== null && commands?.find(cmd.slice(1)) !== undefined) {
          return await this.#askFirst(cmd, arg, trimmed, late)
        }
        return await this.#run(chat, cmd, arg, signal)
      }
    }
  }

  /**
   * Runs a command that changes something: /reset, a plugin's, or (from a late press's Run)
   * /ask or /think, under the turn's deadline.
   */
  async #run(
    chat: number,
    cmd: string,
    arg: string,
    signal: AbortSignal,
    /** What follows the answer: a plan's list, after a late /hold or /ask is run (ADR-0050). */
    after: SentLater[] = [],
  ): Promise<Reply> {
    const commands = this.#commands
    switch (cmd) {
      case '/reset': {
        // The chat's waiting list ends first, with nothing run (#1062), so no note of it is left
        // in the memory the reset clears.
        const waiting = await this.#endPlan(chat)
        await this.#assistant.reset('telegram', String(chat))
        return { text: resetText(waiting) }
      }
      case '/ask':
      case '/think':
      case '/hold': {
        const limited = AbortSignal.any([signal, AbortSignal.timeout(this.turnMs())])
        return await this.#ask(
          chat,
          arg,
          limited,
          undefined,
          cmd === '/think',
          null,
          after,
          undefined,
          false,
          cmd === '/hold',
        )
      }
      case '/automations': {
        // No AI: the engine's own list and switch (#159).
        const a = this.#automations
        if (a === null) return { text: UNKNOWN_COMMAND }
        return await automationsReply(a.door, arg, a.timeZone())
      }
      default: {
        const plugin = commands?.find(cmd.slice(1))
        if (commands !== null && plugin !== undefined)
          return await commands.run(plugin, arg, signal)
        return { text: esc(commands?.off(cmd.slice(1)) ?? UNKNOWN_COMMAND) }
      }
    }
  }

  /**
   * Saves a finding from Telegram with no capture (#505), at once even when late (it changes
   * nothing but the list), timed when it was sent; the reply never repeats its words.
   */
  async #saveFinding(words: string, late: Late | null, chat: number): Promise<Reply> {
    if (this.#findings === null || words === '') return { text: FINDING_USAGE }
    if (findingText(words) === null) {
      return { text: `A finding is at most ${String(MAX_FINDING_CHARS)} characters.` }
    }
    const at = late?.sentAt ?? undefined
    await this.#findings.add({
      text: words,
      source: 'telegram',
      // Its chat, so it links to that chat's newest turn (#1201).
      chat: String(chat),
      ...(at === undefined ? {} : { at }),
    })
    return { text: SAVED }
  }

  /**
   * "forget …" (#152): the question for the facts its keywords match, or null when it isn't one
   * or nothing matches, so the message goes on. It only asks, so a late one is answered as well.
   */
  async #forget(text: string): Promise<Reply | null> {
    if (this.#memory === null || this.#confirms === null) return null
    const words = forgetWords(text)
    if (words === null) return null
    return await forgetReply(this.#memory, this.#confirms, words)
  }

  /**
   * Whether a late message was sent on the owner's day it is now (#1439). A quick log a portal
   * claims from it (a weight, a meal ticked) only sets today's value, so it runs with no question;
   * one from an earlier day, a slash command or a press still asks. Needs the daily summary's
   * clock: without it, every late message asks, as before.
   */
  #sentToday(late: Late): boolean {
    const daily = this.#daily
    if (late.sentAt === null || daily === null) return false
    return daily.dayOf(late.sentAt) === daily.todayKey()
  }

  /** The question for a late command: "This came in 3 h ago: /x. Run it now?" (#86). */
  async #askFirst(command: string, arg: string, shown: string, late: Late): Promise<Reply> {
    const what = `${lateLead(late)}: <code>${esc(clip(shown))}</code>.`
    if (this.#confirms === null) return { text: `${what} Send it again to run it.` }
    const buttons = await this.#confirms.ask(COMMAND_KIND, { command, arg })
    return { text: `${what} Run it now?`, buttons }
  }

  /** The question for an alert's button pressed while core was away (#86). */
  async #askAlertPress(chat: number, message: TgMessage | undefined, data: string): Promise<void> {
    const button = esc(clip(data.split(':')[2] ?? ''))
    const what = `You pressed “${button}” on an alert while I was away.`
    if (this.#confirms === null) {
      await deliver(this.#client, chat, { text: `${what} Press it again to run it.` }, this.#log)
      return
    }
    const buttons = await this.#confirms.ask(ALERT_PRESS_KIND, {
      data,
      messageId: message?.message_id ?? null,
      photo: message?.photo !== undefined,
    })
    await deliver(this.#client, chat, { text: `${what} Run it now?`, buttons }, this.#log)
  }

  async #ask(
    chat: number,
    question: string,
    signal: AbortSignal,
    quoted: string | undefined,
    think: boolean,
    late: Late | null,
    after: SentLater[],
    /** A photo the owner sent (#211), for this turn only. */
    image?: TurnImage,
    /** The words were a voice note's (#212): Silas is told so. */
    spoken = false,
    /** Sent with /hold (ADR-0050): every change of the turn is held for the list. */
    planFirst = false,
    /**
     * The message carries text the owner didn't type (#306), already wrapped: a quote or a
     * forwarded message. A photo and spoken words always do.
     */
    quotes = false,
    /** What core attaches for Silas (a proposal after its Edit press): never outside text. */
    attached?: string,
  ): Promise<Reply> {
    // Fixed by where the words came from, never by AI: any of these holds the turn's changes for
    // Run and Cancel, and keeps it off the chat's waiting list.
    const outside = quotes || image !== undefined || spoken
    const typing = () => {
      this.#client.sendChatAction(chat, 'typing').catch(() => undefined)
    }
    typing()
    const timer = setInterval(typing, TYPING_EVERY_MS)
    // A tool's chat photo (a doorbell snapshot) comes here before the answer; its caption is
    // plain text.
    const sendPhoto: PhotoSender = async (photo, caption) => {
      await sendReply(this.#client, chat, {
        text: caption === undefined ? '' : esc(caption),
        photo,
      })
    }
    // Several of one result go as one album (#1035), their captions plain text.
    const sendAlbum: AlbumSender = async (photos) => {
      await sendPhotoAlbum(this.#client, chat, photos)
    }
    const sentAt = late?.sentAt ?? null
    // The answer as it is written (#210). The reply below is the answer itself, unchanged.
    const drafts = new AnswerDrafts(
      this.#client,
      chat,
      this.#log,
      signal,
      this.#draftSwitch,
      this.#drafts,
    )
    try {
      const result = await this.#assistant.ask('telegram', String(chat), question, signal, {
        sendPhoto,
        sendAlbum,
        ...(quoted === undefined ? {} : { quoted }),
        ...(attached === undefined ? {} : { attached }),
        think,
        ...(sentAt === null ? {} : { late: { sentAt } }),
        ...(image === undefined ? {} : { image }),
        ...(spoken ? { spoken } : {}),
        ...(outside ? { outside } : {}),
        // A fresh message plans (ADR-0050): everything with /hold or while a plan waits, else
        // from its second change on. A late one never does: its changes stay #86's. Nor does one
        // with outside text (#306): its changes wait for their own Run.
        ...(late === null && this.#planning && !outside
          ? { plan: planFirst ? (true as const) : ('second' as const) }
          : {}),
        onProgress: drafts.update,
      })
      const held = result.held ?? []
      if (result.plan !== undefined) {
        // What was held is on the chat's list: it is shown, or changed where it stands.
        await this.#showPlan(chat, result.plan, result.planWas ?? null, after)
      } else if (held.length > 0) {
        // Held for outside text: the turn read some, or the chat's memory holds some and the
        // message doesn't name the change (#306). Else an old message's (#86).
        const marked = held.some((h) => h.outside === true)
        const why = result.outside === true ? 'outside' : marked ? 'memory' : null
        after.push(await this.#heldQuestion(held, late, why, result.turn))
      }
      // A rule's edit or removal waits for Confirm (#290): its preview, with the buttons.
      for (const c of result.confirms ?? []) after.push(confirmReply(c))
      // A cap or the questions limit in plain words, with what still works (#1439): the cap's
      // figures stay on the hub's Usage page.
      const words =
        result.stop === 'cap'
          ? result.text.replace(/^⛔ [^\n]*/, () => capLine(result.text))
          : result.limited === true
            ? `${result.text} ${STILL_WORKS}`
            : result.text
      const answer: Reply = { text: md2html(words) }
      // Silas's own answer, with no outside text in its turn or in the chat's memory (#306): once
      // sent, a reply to it is not outside text by itself.
      if (result.outside !== true && result.afterOutside !== true) this.#ownAnswers.add(answer)
      return answer
    } finally {
      clearInterval(timer)
      await drafts.stop()
    }
  }

  /**
   * The chat's plan after a turn (ADR-0050, #1002). A new list goes out as one message after the
   * answer, with Save and Cancel, and its message is noted on the plan. A list the turn changed
   * is edited where it stands, with the new row's buttons; one the turn emptied says so and
   * loses its buttons. A list the turn left as it was is left alone.
   */
  async #showPlan(
    chat: number,
    plan: Plan | null,
    was: Pick<Plan, 'id' | 'msg'> | null,
    after: SentLater[],
  ): Promise<void> {
    const confirms = this.#confirms
    if (confirms === null) return
    if (plan === null) {
      if (was?.msg === undefined) return
      await this.#editPlan(chat, was.msg, PLAN_EMPTY_LINE)
      return
    }
    if (plan.id === was?.id) return
    const { text, whole } = planListText(plan)
    // A list that can't be shown whole has no Save: what is shown is what runs.
    const buttons = confirms.buttons(PLAN_KIND, plan.id, whole ? undefined : [CANCEL])
    // Names and counts only: the list's words are the owner's.
    this.#log.info(
      { plan: plan.id, items: plan.items.length, edited: plan.msg !== undefined },
      'a plan is shown in Telegram',
    )
    if (plan.msg !== undefined && (await this.#editPlan(chat, plan.msg, text, buttons))) return
    after.push({
      text,
      buttons,
      sent: (messageId) => this.#plans.sent(plan.id, messageId),
    })
  }

  /**
   * Ends the chat's waiting list for /reset (#1062), the way its Cancel does: nothing in it runs,
   * and its message loses its Save and Cancel. Answers how many changes were waiting, or null
   * when none was.
   */
  async #endPlan(chat: number): Promise<number | null> {
    if (!this.#planning) return null
    const plan = await this.#plans.open(planChat(chat))
    if (plan === null || !(await this.#plans.end(planChat(chat)))) return null
    const waiting = plan.items.filter((i) => i.done !== true).length
    if (plan.msg !== undefined) await this.#editPlan(chat, plan.msg, RESET_PLAN_LINE)
    // The plan's id and a count only: its items are the owner's.
    this.#log.info({ plan: plan.id, waiting }, 'reset cancelled a waiting plan')
    return waiting
  }

  /** Puts new words (and buttons) in a plan's list message; false when it can't be edited. */
  async #editPlan(chat: number, messageId: number, html: string, buttons?: Button[][]) {
    const body = {
      chat_id: chat,
      message_id: messageId,
      text: html,
      ...(buttons === undefined ? {} : { reply_markup: { inline_keyboard: buttons } }),
    }
    try {
      await this.#client.editMessage({ ...body, parse_mode: 'HTML' }, false)
      return true
    } catch (err) {
      if (err instanceof TelegramError && /not modified/i.test(err.message)) return true
      // The message is gone or too old to edit: the list goes out again as a new one.
      this.#log.warn({ error: errorName(err) }, "could not edit a plan's list message")
      return false
    }
  }

  /**
   * The held calls of an old question (#86), or of a turn held for outside text (#306, a kind of
   * its own, which counts toward no action's trust), with Run and Cancel.
   */
  async #heldQuestion(
    held: readonly HeldCall[],
    late: Late | null,
    why: 'outside' | 'memory' | null = null,
    /** The turn that held them (#1200), kept with the question. */
    turn?: number,
  ): Promise<Reply> {
    const what = 'what would change something'
    const outside = why !== null
    const lead =
      why === 'outside'
        ? OUTSIDE_LEAD
        : why === 'memory'
          ? MEMORY_LEAD
          : late === null
            ? `I held ${what}`
            : `${lateLead(late)}, so I held ${what}`
    // Every input whole (#306): what Run shows is all of what it runs.
    const shown = heldWhole(held)
    const more = held.length - shown.lines.length
    const lines = [`${lead}:`, ...shown.lines, ...(more > 0 ? [`…and ${String(more)} more.`] : [])]
    const confirms = this.#confirms
    if (confirms === null) return { text: [...lines, 'Send it again to run it.'].join('\n') }
    const kind = outside ? OUTSIDE_KIND : HELD_KIND
    try {
      if (!shown.whole) {
        // Too long for one message: no Run, and the question keeps no call a press could run.
        // Names and counts only: the inputs are the owner's.
        this.#log.info({ held: held.length, kind }, 'held calls too long to show: no Run')
        const { id } = await confirms.question(kind, heldPayload([], turn))
        const buttons = confirms.buttons(kind, id, [CANCEL])
        return { text: [...lines, HELD_TOO_LONG].join('\n'), buttons }
      }
      const buttons = await confirms.ask(kind, heldPayload(held, turn))
      return { text: [...lines, 'Run it now?'].join('\n'), buttons }
    } catch (err) {
      this.#log.error({ err, held: held.length }, 'could not keep held calls for a Run button')
      return {
        text: [...lines, "I couldn't keep them for a Run button: send it again."].join('\n'),
      }
    }
  }

  /**
   * /day [yesterday | a weekday | YYYY-MM-DD] (#108, #1439): a day's lines from the daily summary,
   * today's so far by default. No AI. The lines follow the owner's portal order on the desktop,
   * the rest after in the stored order; a portal that had nothing (no line, or its empty line) is
   * left out and counted in one last line. A line whose class the owner keeps off Telegram (#112)
   * says it is kept in the hub. Today's answer has a Yesterday button.
   */
  async #day(daily: DailySummary, arg: string): Promise<Reply> {
    const today = daily.todayKey()
    const day = dayAsked(arg, today)
    if (day === null) {
      return { text: `Usage: /day, /day yesterday, /day mon or /day ${addDays(today, -2)}` }
    }
    if (day > today) return { text: `${day} hasn't come yet.` }
    const row = await daily.day(day)
    const when = `${dayName(day)} ${day}`
    if (row === null) return { text: `Nothing was stored for ${when}.` }
    const names = daily.names()
    const order = (await this.#portalOrder?.()) ?? []
    const rank = (id: string) => {
      const at = order.indexOf(id)
      return at === -1 ? order.length : at
    }
    // A stable sort: the portals off the desktop keep the stored order among themselves.
    const said = Object.entries(row.lines)
      .filter(([id, l]) => !daily.isEmptyLine(id, l.line))
      .sort(([a], [b]) => rank(a) - rank(b))
    const lines = said.map(
      ([id, l]) =>
        `• <b>${esc(names.get(id) ?? id)}</b>: ${daily.mayGoTo(id, l, 'telegram') ? esc(l.line) : DAY_KEPT}`,
    )
    const shown = new Set(said.map(([id]) => id))
    const nothing = new Set(
      [...daily.lineOwners(), ...Object.keys(row.lines)].filter((id) => !shown.has(id)),
    ).size
    if (nothing > 0) {
      lines.push(`${String(nothing)} ${nothing === 1 ? 'portal' : 'portals'} had nothing.`)
    }
    const title = day === today ? `<b>Today, ${when}</b>, so far` : `<b>${when}</b>`
    return {
      text: [title, ...(lines.length > 0 ? lines : ['No portal had a line.'])].join('\n'),
      // One press to the day before the one shown (#1439), by its key: a press on a later day,
      // or one made while core was away, still shows that day.
      ...(day === today
        ? {
            buttons: [
              [{ text: 'Yesterday', callback_data: `${CORE_CALLBACK}/day ${addDays(today, -1)}` }],
            ],
          }
        : {}),
    }
  }

  #rules(): Reply {
    const rules = this.#assistant.store.get().rules
    if (rules.length === 0) {
      return { text: `No rules yet. Say "from now on …" to teach me one. ${WHERE}` }
    }
    const list = rules.map((r, i) => `${r.on ? '✅' : '⏸'} ${String(i + 1)}. ${esc(r.text)}`)
    // Per rule, a switch and Remove (#290), for the first 20; the rest are in the hub.
    const buttons = rules.slice(0, MAX_RULE_BUTTONS).map((r, i) => {
      const n = String(i + 1)
      return [
        {
          text: r.on ? `⏸ ${n} Off` : `▶ ${n} On`,
          callback_data: `${RULE_CALLBACK}${r.id}:${r.on ? 'off' : 'on'}`,
        },
        { text: `🗑 ${n} Remove`, callback_data: `${RULE_CALLBACK}${r.id}:rm` },
      ]
    })
    const more =
      rules.length > MAX_RULE_BUTTONS ? '\nThe buttons cover the first 20: more in the hub.' : ''
    return {
      text: `<b>Your rules</b>\n${list.join('\n')}\nSay "from now on …" to teach me a new one. ${WHERE}${more}`,
      ...(this.#confirms === null ? {} : { buttons }),
    }
  }

  /**
   * A press of a rule's button under /rules (#290): On and Off apply at once and the list is
   * edited, or sent anew when it is longer than one message or the edit fails; Remove asks the
   * same Confirm question as Silas's tool. The id in the data is checked
   * against the list now, so a stale list can't switch another rule. A press made while core was
   * away runs nothing.
   */
  async #rulePress(
    chat: number,
    message: TgMessage | undefined,
    data: string,
    late: boolean,
  ): Promise<void> {
    const m = RULE_PRESS.exec(data)
    const store = this.#assistant.store
    const rule = m === null ? undefined : store.get().rules.find((r) => r.id === m[1])
    if (m === null || rule === undefined) {
      await deliver(
        this.#client,
        chat,
        { text: 'That rule is gone. Send /rules again.' },
        this.#log,
      )
      return
    }
    if (late) {
      const text = 'You pressed that while I was away, so nothing changed. Send /rules again.'
      await deliver(this.#client, chat, { text }, this.#log)
      return
    }
    const op = m[2] ?? ''
    this.#log.info({ id: rule.id, op }, 'rule button')
    if (op === 'rm') {
      if (this.#confirms === null) return
      const { confirm } = await askRuleChange(this.#confirms, store, this.#log, 'remove', rule.id)
      await deliver(this.#client, chat, confirmReply(confirm), this.#log)
      return
    }
    await store.setRule(rule.id, op === 'on')
    const list = this.#rules()
    // Only a list of one message is edited: a longer one went out in parts, with the buttons on
    // the last, which can't hold the whole list. It goes anew, as it does when the edit fails.
    if (message !== undefined && split(list.text).length === 1) {
      const markup =
        list.buttons === undefined ? {} : { reply_markup: { inline_keyboard: list.buttons } }
      const body = { chat_id: chat, message_id: message.message_id, text: list.text }
      const edited = await this.#client
        .editMessage({ ...body, parse_mode: 'HTML', ...markup }, false)
        .then(
          () => true,
          (err: unknown) => {
            if (err instanceof TelegramError && /not modified/i.test(err.message)) return true
            this.#log.warn(
              { error: errorName(err) },
              'could not edit the rules list; sending it anew',
            )
            return false
          },
        )
      if (edited) return
    }
    await deliver(this.#client, chat, list, this.#log)
  }

  /**
   * Sends a reply; true when it went out whole. A portal command's reply joins the owner's
   * conversation as a note (#208) unless it surely didn't land.
   */
  async #send(chat: number, reply: Reply): Promise<boolean> {
    // The messages one of Silas's own clean answers becomes are noted by id (#306).
    const noted = (id: number) => {
      this.#noteOwnAnswer(chat, id)
    }
    const opts = this.#ownAnswers.has(reply) ? { onSent: noted } : {}
    const landed = await deliverReply(this.#client, chat, reply, this.#log, opts)
    if (reply.note !== undefined && landed !== 'no') {
      await this.#assistant.noteSent('telegram', String(chat), reply.note)
    }
    return landed === 'yes'
  }

  /** Notes a message as one of Silas's own answers, forgetting the oldest past the limit. */
  #noteOwnAnswer(chat: number, messageId: number): void {
    // A send whose answer didn't read as a message has no id to know it by.
    if (messageId <= 0) return
    const ids = this.#ownSent.get(chat) ?? new Set<number>()
    this.#ownSent.set(chat, ids)
    ids.add(messageId)
    if (ids.size <= OWN_ANSWERS_KEPT) return
    const oldest = ids.values().next().value
    if (oldest !== undefined) ids.delete(oldest)
  }

  /** Whether a quoted message is one of Silas's own answers that core still knows (#306). */
  #ownAnswer(chat: number, messageId: number | undefined): boolean {
    return messageId !== undefined && this.#ownSent.get(chat)?.has(messageId) === true
  }

  /**
   * Sends what follows an answer, in order, never throwing. One with `sent` (a plan's list) tells
   * it which message it became, so a later change edits that message.
   */
  async #sendLater(chat: number, after: readonly SentLater[]): Promise<void> {
    for (const { sent, ...reply } of after) {
      if (sent === undefined) {
        await deliver(this.#client, chat, reply, this.#log)
        continue
      }
      try {
        await sent(await sendReply(this.#client, chat, reply))
      } catch (err) {
        this.#log.warn({ error: errorName(err) }, 'a list message could not be sent')
      }
    }
  }

  /**
   * A message that failed (#1439): a portal's own refusal as it says it; Claude's failure or a
   * fault in plain words, what still works and a Try again button that runs `again` anew; a cap
   * in plain words with no figure; a stop as the stop says.
   */
  async #failed(
    chat: number,
    name: LogName,
    err: unknown,
    t0: number,
    signal: AbortSignal,
    again?: z.input<typeof RetryPayload>,
  ): Promise<void> {
    const ms = Math.round(performance.now() - t0)
    let text: string
    let retry = false
    if (err instanceof ActionError) {
      this.#log.info({ ...name, ok: false, code: err.code, ms }, 'telegram message')
      if (err.code === 'ai_cap_reached') text = esc(capLine(err.message))
      else if (AI_DOWN.has(err.code)) {
        text = `⚠️ ${esc(err.message)} ${STILL_WORKS}`
        retry = true
      } else text = `⚠️ ${esc(err.message)}`
    } else if (signal.aborted) {
      // The turn's deadline, or core stopping, ended it outside the assistant's own loop (which
      // answers for itself), such as while a plugin looked at the message.
      const stop = timedOut(signal) ? 'deadline' : 'cancelled'
      this.#log.info({ ...name, ok: false, stop, ms }, 'telegram message')
      text = esc(cancelText(signal))
    } else {
      this.#log.error({ err, ...name, ms }, 'telegram message failed')
      text = esc(FAULT_LINE)
      retry = true
    }
    const buttons =
      retry && again !== undefined && this.#confirms !== null
        ? await this.#confirms.ask(RETRY_KIND, again).catch(() => undefined)
        : undefined
    await deliver(
      this.#client,
      chat,
      { text, ...(buttons === undefined ? {} : { buttons }) },
      this.#log,
    )
  }
}
