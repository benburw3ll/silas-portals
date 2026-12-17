// The weekly report's words and its memory (#110, ADR-0095): what the one AI call is asked, the
// check on what it answers, and the last few reports, kept so a press under one changes its own
// line and leaves the rest. The report says only what Silas noticed: no daily lines, no goal list,
// no counts the owner can already see.
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { TONES } from '../assistant/prompt.ts'
import type { AssistantSettings } from '../assistant/settings.ts'
import type { Db } from '../db/client.ts'
import { settings } from '../db/schema/core.ts'
import type { NoticeView } from '../notices/service.ts'

/** The most notices one report tells. */
export const MAX_TOLD = 3
/** The most the one call chooses from. */
export const MAX_ASKED = 6
/** The longest an item may be; a longer one goes as the notice's own sentence. */
const MAX_ITEM_CHARS = 320
const HEAD = '**What I noticed**'
export const NOTHING_LINE = 'Nothing new worth telling you this week.'

/** What the call answers: the notices it picked, best first, each in its own words. */
export const Written = z.object({
  items: z.array(
    z.object({
      id: z.int().describe('The id of the notice it is about'),
      text: z.string().describe('One or two short sentences for the owner'),
    }),
  ),
})

/** The call's system prompt: the coach's name and tone (#144), and what to write. */
export function reportSystem(s: AssistantSettings, ownerName: string): string {
  const o = ownerName === '' ? 'the owner' : ownerName
  const voice =
    s.voice === ''
      ? ''
      : `\n\nYour voice, in ${o}'s words (it shapes how you sound, never what you report): ${s.voice}`
  return `You are ${s.name}, ${o}'s coach for focus, routines and habits. ${TONES[s.coach.tone]}

Once a week you tell ${o} what you noticed by yourself in the data of ${o}'s portals. The message below lists what core found: each notice has an id, what was found in plain words, the evidence behind it and, for some, the one change ${o} can make with a button under your message. Core has checked each one against chance; "strong" is surer than "clear". It is all you know.

Pick the one to ${String(MAX_TOLD)} notices ${o} would most want to know and has most likely not seen, the most useful first. Leave out any that isn't worth ${o}'s time. Write each as a friend who pays attention would say it, to ${o} as "you", in at most two short sentences and 35 words:
- First what you found, with only the one or two numbers that make the point. Then what it is good for: the change its button makes, as an offer ("Want me to move it to 12:00?"), or what the notice itself calls worth a try. When it has neither, stop after what you found: never think up advice of your own.
- The evidence is for you, to judge by. Never repeat it: no days compared, no weeks looked at, no word on how it was checked.
- ${o} knows the buttons. Don't explain them, and never say that a change is made or not made yet.
- Use only numbers its notice gives, written the same way. Never work out a new one: no difference, no share, no "twice" or "half".
- Say what goes with what, never what causes it: no "because", "leads to", "due to" or "thanks to".
- No greeting, no heading, no recap, no praise for logging, and no advice a doctor should give.
- Plain text, no lists.${voice}

Two examples, on invented notices: "You nearly always skip the “Dust the orb” reminder: 2 of 30 times acted on. Want me to switch it off?" and "Your hum runs at 71% on mornings after an early supper, against 54% on the others. Try an early supper on a few nights this week and see if it holds."`
}

/** The notices as the call reads them. */
export function reportText(notices: readonly NoticeView[]): string {
  return notices
    .map((n) =>
      [
        `[Notice ${String(n.id)}, ${n.strength}]`,
        n.text,
        `Evidence: ${n.evidence}`,
        ...(n.fix === null ? [] : [`Its button: “${n.fix.label}”. ${n.fix.title}.`]),
      ].join('\n'),
    )
    .join('\n\n')
}

/**
 * Number words as digits; "one" stays out, since it is mostly a pronoun. A Map, so a word such as
 * "constructor" finds nothing.
 */
const WORDS: ReadonlyMap<string, string> = new Map([
  ['two', '2'],
  ['three', '3'],
  ['four', '4'],
  ['five', '5'],
  ['six', '6'],
  ['seven', '7'],
  ['eight', '8'],
  ['nine', '9'],
  ['ten', '10'],
  ['eleven', '11'],
  ['twelve', '12'],
])
/** Sums in words, which no notice gives: refused unless its own words have them. */
const SUMS =
  /\b(?:half|halves|halved|third|thirds|quarter|quarters|twice|double|doubled|triple|tripled|dozen|dozens)\b/gi
const CAUSES =
  /\b(?:because|causes?|caused|causing|leads? to|leading to|led to|due to|thanks to|results? in|resulted in|as a result|makes? you|made you|the reason)\b/i

/** Advice, which only core gives (ADR-0095), and an offer, which needs a button to make it. */
const ADVICE = /\b(?:try|trying|aim for|consider|you (?:could|should|might))\b/i
const OFFER = /\b(?:want me to|shall i|should i|i can|i could)\b/i

/** Every number in a text: "14:30", "64%", "7.5", and number words as digits. */
function numbersIn(text: string): string[] {
  const plain = text
    .toLowerCase()
    .replace(/\b[a-z]+\b/g, (w) => WORDS.get(w) ?? w)
    .replace(/(\d)\s*(?:percent|per cent)\b/g, '$1%')
  return plain.match(/\d+(?:[.:,]\d+)*%?/g) ?? []
}

/**
 * Whether an item says only what its notice does: a fit length, every number one of the notice's
 * own (a percentage may lose its sign, never gain one), no sum in words, no cause, and no advice
 * or offer its notice doesn't give.
 */
export function faithful(text: string, notice: NoticeView): boolean {
  const own = [notice.text, notice.evidence, notice.fix?.title ?? '', notice.fix?.label ?? '']
    .join(' ')
    .toLowerCase()
    // "Once" and "never" are counts too: "1 of 25" says the same.
    .replace(/\bonce\b/g, 'once 1')
    .replace(/\bnever\b/g, 'never 0')
  const numbers = new Set(numbersIn(own).flatMap((n) => [n, n.replace('%', '')]))
  return (
    text !== '' &&
    text.length <= MAX_ITEM_CHARS &&
    !CAUSES.test(text) &&
    (notice.fix !== null || !OFFER.test(text)) &&
    (notice.fix !== null || own.includes('worth a try') || !ADVICE.test(text)) &&
    numbersIn(text).every((n) => numbers.has(n)) &&
    (text.match(SUMS) ?? []).every((w) => own.includes(w.toLowerCase()))
  )
}

/** One notice told, and what a press under it did. */
const Item = z.object({
  notice: z.int(),
  text: z.string(),
  /** Its question's id (#86), or null where it has no buttons. */
  question: z.int().nullable(),
  /** The label of its fix's button, or null without one. */
  fix: z.string().nullable(),
  done: z.string().nullable(),
})
export type ReportItem = z.output<typeof Item>
const Report = z.object({ id: z.string(), items: z.array(Item) })
export type Report = z.output<typeof Report>

/** A report as both chats show it: its items numbered, so a button can name one. */
export function reportWords(items: readonly Pick<ReportItem, 'text' | 'done'>[]): string {
  const lines = items.map(
    (i, n) =>
      `${items.length === 1 ? '' : `${String(n + 1)}. `}${i.text}${i.done === null ? '' : `\n${i.done}`}`,
  )
  return [HEAD, ...lines].join('\n\n')
}

const OWNER = 'coach'
const KEY = 'reports'
/** The reports whose buttons still work: more than their four weeks hold. */
const KEPT = 6

/** The last few reports: ids, the words that went, and what each press did. */
export class ReportStore {
  readonly #db: Db

  constructor(db: Db) {
    this.#db = db
  }

  /** Changes the kept reports in one transaction, so two presses at once both land. */
  #change(at: Date, change: (reports: Report[]) => Report[]): Report[] {
    const here = and(eq(settings.owner, OWNER), eq(settings.key, KEY))
    return this.#db.orm.transaction(
      (tx) => {
        const [row] = tx.select({ value: settings.value }).from(settings).where(here).all()
        const kept = z.array(Report).safeParse(row?.value)
        const value = change(kept.success ? kept.data : []).slice(-KEPT)
        const updatedAt = at.toISOString()
        tx.insert(settings)
          .values({ owner: OWNER, key: KEY, value, updatedAt })
          .onConflictDoUpdate({ target: [settings.owner, settings.key], set: { value, updatedAt } })
          .run()
        return value
      },
      { behavior: 'immediate' },
    )
  }

  add(report: Report, at: Date): void {
    this.#change(at, (reports) => [...reports.filter((r) => r.id !== report.id), report])
  }

  /** Notes what a press did to one item; the report as it now is, or null when it isn't kept. */
  settle(id: string, notice: number, done: string, at: Date): Report | null {
    const kept = this.#change(at, (reports) =>
      reports.map((r) =>
        r.id === id
          ? { ...r, items: r.items.map((i) => (i.notice === notice ? { ...i, done } : i)) }
          : r,
      ),
    )
    return kept.find((r) => r.id === id) ?? null
  }
}
