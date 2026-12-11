// Quick add in one line, shared by the widget's input and the bot's "/todo add ...":
// "sort the mail 15m #home" is the task "sort the mail", a 15-minute block, in the area "home".
// Nothing here blocks: no minutes takes the default, no tag leaves it in no area, and an unknown
// tag makes the area (the server's job). Durations count only at the end of the line, so "take 2
// mins to breathe" keeps its words. A day word counts only as the last word of the title
// ("call the vet tomorrow", "mow the lawn saturday", "sort the shed backlog"); no day word leaves
// `when` null, and the task goes on today. Ordinary words stay words: "sat" and "sun" are no day
// words (only "saturday" and "sunday"), and "backlog" after "the", "a" or "my" ("review the
// backlog") is the title's. No Node imports: the widget uses it too.
import {
  MAX_AREA_NAME_CHARS,
  MAX_BLOCK_MINUTES,
  MAX_SHOP_ADD,
  MAX_SHOP_QUANTITY,
  MAX_TITLE_CHARS,
} from './contract.ts'

export interface QuickAdd {
  title: string
  minutes: number | null
  /** The area's name as typed, without the "#"; null when there is no tag. */
  area: string | null
  /** The day word at the end of the line, if any; `whenToDay` turns it into a day. */
  when: QuickWhen | null
}

/** A day as the quick line names it: today, tomorrow, the next such weekday (0 is Sunday), or the Backlog. */
export type QuickWhen =
  | { kind: 'today' }
  | { kind: 'tomorrow' }
  | { kind: 'weekday'; weekday: number }
  | { kind: 'backlog' }

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const
/**
 * The last word of what is left, after an optional "on": a day word. Bare "sat" and "sun" are
 * left out: "sit in the sun" is a title, not a task for Sunday.
 */
const WHEN =
  /\s(?:on\s+)?(today|tomorrow|backlog|sunday|mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|saturday)\s*$/iu
/** An article or determiner as the last word: "backlog" after it is a thing, not the Backlog. */
const ARTICLE = /\s(?:the|a|an|my|our|this|that)\s*$/iu

/**
 * The owner day a day word means, counted from `today` ("YYYY-MM-DD"); null is the Backlog. A
 * weekday is the next such day after today, so "fri" said on a Friday is a week away.
 */
export function whenToDay(when: QuickWhen, today: string): string | null {
  if (when.kind === 'backlog') return null
  const start = Date.parse(`${today}T00:00:00Z`)
  let ahead = 0
  if (when.kind === 'tomorrow') ahead = 1
  if (when.kind === 'weekday') ahead = (when.weekday - new Date(start).getUTCDay() + 7) % 7 || 7
  return new Date(start + ahead * 86_400_000).toISOString().slice(0, 10)
}

/**
 * A tag starts with a letter, so "fix #3" stays in the title. It is one word, or words joined by
 * " & " ("#Home & Garden"): a title's word never starts with "&", so the name can't be misread,
 * where a plain space could be either. A joined name longer than a category's name can be reads
 * its first word only (ONE_TAG).
 */
const TAG = /(?:^|\s)#(\p{L}[\p{L}\p{N}_-]{0,39}(?:\s+&\s+\p{L}[\p{L}\p{N}_-]{0,39})*)/u
const ONE_TAG = /(?:^|\s)#(\p{L}[\p{L}\p{N}_-]{0,39})/u
/** Minutes, then hours, each only at the end of what is left: "1h 30m", "for 20 minutes". */
const MINUTES = /\s(?:for\s+)?(\d{1,3})\s*(?:m|min|mins|minute|minutes)\.?\s*$/iu
const HOURS = /\s(?:for\s+)?(\d{1,2}(?:\.\d{1,2})?)\s*(?:h|hr|hrs|hour|hours)\.?\s*$/iu

/** The text with the match cut out where it matched (not the first place its text appears). */
const cut = (text: string, m: RegExpExecArray): string =>
  `${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`

/** How area names compare, so "#home" finds "Home" and "home-office" finds "Home Office". */
export const areaKey = (name: string): string =>
  name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s_-]+/g, '')

/** One thing to buy, as a line of the shopping list's quick add gives it. */
export interface ShopLine {
  name: string
  quantity: number
}

/** "eggs x2", "eggs ×2", "eggs 2x"; and "2x eggs", "2 x eggs" before the name. */
const QTY_AFTER = /^(.*?)\s+(?:[x×]\s*(\d{1,3})|(\d{1,3})\s*[x×])$/iu
const QTY_BEFORE = /^(\d{1,3})\s*[x×]\s+(.+)$/iu

/** One thing's words and quantity; null when no name is left. */
function shopLine(part: string): ShopLine | null {
  let name = part.replace(/\s+/g, ' ').trim()
  let quantity = 1
  const after = QTY_AFTER.exec(name)
  const before = after === null ? QTY_BEFORE.exec(name) : null
  if (after !== null) {
    name = after[1] ?? ''
    quantity = Number(after[2] ?? after[3])
  } else if (before !== null) {
    name = before[2] ?? ''
    quantity = Number(before[1])
  }
  name = name.trim().slice(0, MAX_TITLE_CHARS).trimEnd()
  if (name === '') return null
  return { name, quantity: Math.min(Math.max(quantity, 1), MAX_SHOP_QUANTITY) }
}

/**
 * Reads one line of the shopping list's quick add, shared by the widget and "/todo shop add":
 * "milk, eggs x2" is milk and two eggs. A comma (or a semicolon or a new line) is between things;
 * "x2" or "2x" says how many. At most MAX_SHOP_ADD things; empty when nothing is named.
 */
export function parseShopAdd(line: string): ShopLine[] {
  return line
    .split(/[,;\n]+/u)
    .map(shopLine)
    .filter((l): l is ShopLine => l !== null)
    .slice(0, MAX_SHOP_ADD)
}

/** The day word at the end of `rest`, and what is left without it; never the whole line. */
function readWhen(rest: string): { when: QuickWhen | null; rest: string } {
  const day = WHEN.exec(rest)
  // A day word alone is a title ("tomorrow"), never a task with no words.
  if (day === null || rest.slice(0, day.index).trim() === '') return { when: null, rest }
  const word = (day[1] ?? '').toLowerCase()
  // "review the backlog" is about a backlog; "sort the shed backlog" goes in the Backlog.
  if (word === 'backlog' && ARTICLE.test(rest.slice(0, day.index))) return { when: null, rest }
  const weekday = WEEKDAYS.findIndex((w) => word.startsWith(w))
  const when: QuickWhen =
    word === 'today' || word === 'tomorrow' || word === 'backlog'
      ? { kind: word }
      : { kind: 'weekday', weekday }
  return { when, rest: cut(rest, day) }
}

/**
 * Reads one line of quick add; null when nothing is left for a title. `tag: false` reads no #tag:
 * the caller has cut the line's category already, so a second "#word" stays in the title.
 */
export function parseQuickAdd(line: string, opts: { tag?: boolean } = {}): QuickAdd | null {
  let rest = ` ${line.trim()} `
  let area: string | null = null
  let minutes: number | null = null

  const joined = opts.tag === false ? null : TAG.exec(rest)
  const tag =
    joined !== null && (joined[1] ?? '').replace(/\s+/g, ' ').length > MAX_AREA_NAME_CHARS
      ? ONE_TAG.exec(rest)
      : joined
  if (tag !== null) {
    area = (tag[1] ?? '').replace(/\s+/g, ' ')
    rest = cut(rest, tag)
  }
  rest = rest.replace(/[\s.,;:!]+$/u, ' ')
  // The day word may come after the length ("25m tomorrow") or before it ("tomorrow 25m").
  const first = readWhen(rest)
  let when = first.when
  rest = first.rest
  const mins = MINUTES.exec(rest)
  if (mins !== null) {
    minutes = Number(mins[1])
    rest = cut(rest, mins)
  }
  const hours = HOURS.exec(rest)
  if (hours !== null) {
    minutes = (minutes ?? 0) + Math.round(Number(hours[1]) * 60)
    rest = cut(rest, hours)
  }
  if (minutes !== null && (minutes < 1 || minutes > MAX_BLOCK_MINUTES)) minutes = null
  if (when === null) ({ when, rest } = readWhen(rest))

  const title = rest.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_CHARS).trimEnd()
  if (title === '') return null
  return { title, minutes, area, when }
}
