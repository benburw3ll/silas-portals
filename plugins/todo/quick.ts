// Quick add in one line, shared by the widget's input and the bot's "/todo add ...":
// "sort the mail 15m #home" is the task "sort the mail", a 15-minute block, in the area "home".
// Nothing here blocks: no minutes takes the default, no tag leaves it in no area, and an unknown
// tag makes the area (the server's job). Durations count only at the end of the line, so "take 2
// mins to breathe" keeps its words. No Node imports: the widget uses it too.
import { MAX_BLOCK_MINUTES, MAX_TITLE_CHARS } from './contract.ts'

export interface QuickAdd {
  title: string
  minutes: number | null
  /** The area's name as typed, without the "#"; null when there is no tag. */
  area: string | null
}

/** A tag starts with a letter, so "fix #3" stays in the title. */
const TAG = /(?:^|\s)#(\p{L}[\p{L}\p{N}_-]{0,39})/u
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

/** Reads one line of quick add; null when nothing is left for a title. */
export function parseQuickAdd(line: string): QuickAdd | null {
  let rest = ` ${line.trim()} `
  let area: string | null = null
  let minutes: number | null = null

  const tag = TAG.exec(rest)
  if (tag !== null) {
    area = tag[1] ?? null
    rest = cut(rest, tag)
  }
  rest = rest.replace(/[\s.,;:!]+$/u, ' ')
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

  const title = rest.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_CHARS).trimEnd()
  if (title === '') return null
  return { title, minutes, area }
}
