// Turns that look wrong (#1201), marked by core with no AI: only patterns and counts over a turn's
// own record (turns.ts, ADR-0065). An answer that reports a change nothing made (`claim`), a write
// that failed while the answer says nothing of it (`failure`), a portal the answer named but the
// message didn't carry (`not-attached`), the owner's "no" or near repeat within two minutes of the
// answer (`correction`), and a finding saved just after a turn (`finding`). A mark changes nothing
// and sends nothing: no message, alert, nudge or proposal. A Claude Code session reads the open
// ones with `cli assistant marks`; the owner closes one with `cli assistant marks done`.
//
// `detail` is a word code makes (a verb, `no`, `repeat`, a tool name, portal ids), never the
// owner's words. Logs hold turn ids, kinds and counts.
import { and, desc, eq, gte, inArray, isNull, type SQL } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import {
  assistantMarks,
  assistantTurns,
  type MARK_DONE,
  type MARK_KINDS,
} from '../db/schema/core.ts'
import type { TurnStop } from './loop.ts'
import { RECENT_MS } from './select.ts'
import type { TurnRow } from './turns.ts'

export type MarkKind = (typeof MARK_KINDS)[number]
export type MarkDone = (typeof MARK_DONE)[number]
export type MarkRow = typeof assistantMarks.$inferSelect

/** A mark as a turn's check makes it. */
export interface NewMark {
  kind: MarkKind
  detail: string
  finding?: number
}

/** How soon after an answer a message can correct it. */
export const CORRECTION_MS = 2 * 60_000
/** The longest detail. */
const DETAIL_CHARS = 60

/** Sentences: at an end mark followed by a space, or at a line break. */
const sentences = (text: string): string[] =>
  text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.replace(/^[\s*_>•-]+/, '').trim())
    .filter((s) => s !== '')

const VERBS =
  'added|logged|saved|set|turned (?:on|off)|switched (?:on|off)|changed|updated|moved|removed|' +
  'deleted|cancell?ed|created|scheduled|ticked(?: off)?|marked|booked|started|stopped|renamed|' +
  'cleared|paused|resumed|enabled|disabled|dimmed|locked|unlocked|sent|archived|replaced'
/** An opener before a report: "Okay, added …", "Got it, logged …", "Sure, turned off …". */
const OPENER = String.raw`(?:(?:ok(?:ay)?|sure|got it|alright|all right|great|yes|yep|right)\b[\s,!.:—–-]*)?`
/** A count or a label, not a report: "Set 1: 8 reps", "Logged today: …", "Saved $40 on …". */
const NOT_LABEL = String.raw`(?!\s*(?:\d|:|[$£€]|for today\b|today\b|at \d))`
/** "Added …", "I've turned off …", "I have set …", "Okay, logged …". */
const REPORTS = new RegExp(
  String.raw`^${OPENER}(?:(?:i['’]ve|i have|i)\s+(?:just\s+)?)?(${VERBS})\b${NOT_LABEL}`,
  'i',
)
/** An answer that starts "Done", but not "Done for today: 3 of 4". */
const DONE = new RegExp(String.raw`^${OPENER}done\b${NOT_LABEL}`, 'i')
/** "… is now on", "… are now set". */
const NOW_IS = /\b(?:is|are)\s+now\s+(on|off|set|saved|logged|scheduled|active|paused|locked)\b/i
/** A negation, an offer, a condition, a question word or an earlier time: not a report. */
const NOT_A_REPORT = new RegExp(
  [
    String.raw`\b(?:not|no|never|nothing|none|neither|nor)\b`,
    String.raw`n['’]t\b`,
    String.raw`\b(?:cannot|unable|failed)\b`,
    String.raw`\b(?:if|unless|once|when|whether|would|could|should|shall|can|may|might|want|like|ready|happy|let me|i['’]ll|i will|i['’]d)\b`,
    String.raw`\b(?:already|earlier|before|previously|yesterday|last (?:time|week|night))\b`,
  ].join('|'),
  'i',
)

/**
 * The word of a sentence in `answer` that reports a change, made by code ("added", "turned-off",
 * "now-on", "done"), or null. A sentence with a question mark, a negation, an offer, a condition
 * or an earlier time reports nothing.
 */
export function claimsChange(answer: string): string | null {
  const all = sentences(answer)
  for (const [i, s] of all.entries()) {
    if (s.includes('?') || NOT_A_REPORT.test(s)) continue
    if (i === 0 && DONE.test(s)) return 'done'
    const m = REPORTS.exec(s)
    if (m?.[1] !== undefined) return m[1].toLowerCase().replace(/\s+/g, '-')
    const now = NOW_IS.exec(s)
    if (now?.[1] !== undefined) return `now-${now[1].toLowerCase()}`
  }
  return null
}

/** An answer that says something went wrong. */
const FAILURE_WORDS =
  /\b(?:fail(?:ed|s|ure)?|error|wrong|unable|cannot|could not|did not|was not|not (?:saved|done|changed|logged|work(?:ed|ing)?)|problem|sorry|issue)\b|\b(?:did|was|were|could|is|are|has|have)n['’]t\b/i

/** What a turn's check reads: its stop, its answer as sent, what ran, held and asked. */
export interface TurnFacts {
  stop: TurnStop
  answer: string
  ran: readonly { tool: string; writes: boolean; outcome: 'done' | 'failed' | 'unsure' }[]
  held: number
  /** Questions a tool left for the owner (a rule's Confirm, #290). */
  confirms: number
  /** A tool the turn answers itself ran (`assistant.planEdit`, ADR-0050). */
  inTurn: boolean
  /** The portals `#notAttached()` found (#1116), by id. */
  notAttached: readonly string[]
}

const clip = (s: string): string => s.slice(0, DETAIL_CHARS)

/** The marks a turn earns as it ends: `claim`, `failure` and `not-attached`. No AI. */
export function turnMarks(t: TurnFacts): NewMark[] {
  const marks: NewMark[] = []
  const wrote = t.ran.some((r) => r.writes && r.outcome !== 'failed')
  const answered = t.stop === 'answered' || t.stop === 'cut-short'
  if (answered && !wrote && t.held === 0 && t.confirms === 0 && !t.inTurn) {
    const verb = claimsChange(t.answer)
    if (verb !== null) marks.push({ kind: 'claim', detail: clip(verb) })
  }
  if (!FAILURE_WORDS.test(t.answer)) {
    const failed = new Set<string>()
    for (const [i, r] of t.ran.entries()) {
      if (!r.writes || r.outcome !== 'failed') continue
      if (t.ran.slice(i + 1).some((l) => l.tool === r.tool && l.outcome === 'done')) continue
      failed.add(r.tool)
    }
    for (const tool of failed) marks.push({ kind: 'failure', detail: clip(tool) })
  }
  if (t.notAttached.length > 0) {
    marks.push({ kind: 'not-attached', detail: clip(t.notAttached.join(',')) })
  }
  return marks
}

/** A message's words, lower case, without punctuation. */
const tokens = (s: string): string[] =>
  s
    .toLowerCase()
    .replace(/[’']/g, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w !== '')

/** The starts that correct an answer, as code's words. */
const CORRECTIONS: readonly [RegExp, string][] = [
  [/^(?:no thanks?|no thank you|no worries)\b/, ''],
  [/^(?:no|nope)\b/, 'no'],
  [/^wrong\b/, 'wrong'],
  [/^(?:thats not|that is not)\b/, 'thats-not'],
  [/^not that\b/, 'not-that'],
  [/^undo\b/, 'undo'],
  [/^(?:you didnt|you did not)\b/, 'you-didnt'],
]

/**
 * Whether `text` corrects the chat's last turn (its message `asked` and its `answer`): it starts
 * with "no", "nope", "wrong", "that's not", "not that", "undo" or "you didn't", or nearly repeats
 * the earlier message (the same words after case and punctuation, or 80% of the words shared, 3
 * at least). A bare "no" after a question, "no thanks" and "no worries" don't count. The word, or
 * null. The caller checks the time.
 */
export function correctionOf(text: string, asked: string, answer: string | null): string | null {
  const said = tokens(text)
  const plain = said.join(' ')
  for (const [start, word] of CORRECTIONS) {
    if (!start.test(plain)) continue
    if (word === '') return null
    // A bare no to a question, wherever core's own lines put the question in the answer.
    if ((plain === 'no' || plain === 'nope') && /\?\W*$/m.test(answer ?? '')) return null
    return word
  }
  const before = tokens(asked)
  if (said.length === 0 || before.length === 0) return null
  if (said.length >= 3 && plain === before.join(' ')) return 'repeat'
  const a = new Set(said)
  const b = new Set(before)
  const shared = [...a].filter((w) => b.has(w)).length
  return shared >= 3 && shared / Math.max(a.size, b.size) >= 0.8 ? 'repeat' : null
}

/** A mark with the turn it marks, for `cli assistant marks`. */
export interface MarkedTurn {
  mark: MarkRow
  turn: TurnRow
}

/** The marks' table. Every method is a statement or two; none calls AI. */
export class TurnMarks {
  readonly #db: Db

  constructor(db: Db) {
    this.#db = db
  }

  /** Adds marks to a turn; the same kind and detail on a turn is kept once. Answers how many. */
  async add(turn: number, marks: readonly NewMark[], at: Date): Promise<number> {
    if (marks.length === 0) return 0
    const rows = await this.#db.orm
      .insert(assistantMarks)
      .values(
        marks.map((m) => ({
          turn,
          kind: m.kind,
          detail: clip(m.detail),
          finding: m.finding ?? null,
          createdAt: at.toISOString(),
        })),
      )
      .onConflictDoNothing()
      .returning({ id: assistantMarks.id })
    return rows.length
  }

  /**
   * Links a finding to the turn it is likely about (#1201): a Telegram one to that chat's newest
   * turn, a hotkey one to the newest desktop or hub turn, either ended under RECENT_MS before the
   * finding; otherwise to none. Answers the turn's id, or null.
   */
  async linkFinding(
    finding: { id: number; source: 'hotkey' | 'telegram'; createdAt: string },
    chat: string | null,
  ): Promise<number | null> {
    const where =
      finding.source === 'telegram'
        ? chat === null
          ? null
          : and(eq(assistantTurns.channel, 'telegram'), eq(assistantTurns.chat, chat))
        : inArray(assistantTurns.channel, ['desktop', 'hub'])
    if (where === null) return null
    const [turn] = await this.#db.orm
      .select({ id: assistantTurns.id, at: assistantTurns.at })
      .from(assistantTurns)
      .where(where)
      .orderBy(desc(assistantTurns.id))
      .limit(1)
    const at = new Date(finding.createdAt)
    const ago = turn === undefined ? -1 : at.getTime() - new Date(turn.at).getTime()
    if (turn === undefined || ago < 0 || ago >= RECENT_MS) return null
    await this.add(turn.id, [{ kind: 'finding', detail: finding.source, finding: finding.id }], at)
    return turn.id
  }

  /** The marks, newest first, each with its turn: open ones only, or made since `since`. */
  async list(q: { open?: boolean; since?: Date } = {}): Promise<MarkedTurn[]> {
    const where: SQL[] = []
    if (q.open === true) where.push(isNull(assistantMarks.doneAt))
    if (q.since !== undefined) where.push(gte(assistantMarks.createdAt, q.since.toISOString()))
    const rows = await this.#db.orm
      .select({ mark: assistantMarks, turn: assistantTurns })
      .from(assistantMarks)
      .innerJoin(assistantTurns, eq(assistantMarks.turn, assistantTurns.id))
      .where(and(...where))
      .orderBy(desc(assistantMarks.id))
    return rows
  }

  /** Closes an open mark (the owner's command): false when there is none open with that id. */
  async done(id: number, done: MarkDone, ref: string | null, at: Date): Promise<boolean> {
    const rows = await this.#db.orm
      .update(assistantMarks)
      .set({ done, ref, doneAt: at.toISOString() })
      .where(and(eq(assistantMarks.id, id), isNull(assistantMarks.doneAt)))
      .returning({ id: assistantMarks.id })
    return rows.length > 0
  }
}
