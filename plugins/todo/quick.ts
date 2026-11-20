// Quick add in one line, shared by the widget's input and the bot's "/todo add ...":
// "clean bathroom 20m #home" is the task "clean bathroom", a 20-minute block, in the area "home".
// Nothing here blocks: no minutes takes the default, no tag leaves it in no area, and an unknown
// tag makes the area (the server's job). No Node imports: the widget uses it too.
import { MAX_BLOCK_MINUTES, MAX_TITLE_CHARS } from './contract.ts'

export interface QuickAdd {
  title: string
  minutes: number | null
  /** The area's name as typed, without the "#"; null when there is no tag. */
  area: string | null
}

const TAG = /(?:^|\s)#([\p{L}\p{N}][\p{L}\p{N}_-]{0,39})/u
const MINUTES =
  /(?:^|\s)(?:for\s+)?(\d{1,3})\s*(?:m|min|mins|minute|minutes)\b\.?/iu
const HOURS =
  /(?:^|\s)(?:for\s+)?(\d{1,2}(?:\.\d{1,2})?)\s*(?:h|hr|hrs|hour|hours)\b\.?/iu

/** Reads one line of quick add; null when nothing is left for a title. */
export function parseQuickAdd(line: string): QuickAdd | null {
  let rest = ` ${line.trim()} `
  let area: string | null = null
  let minutes: number | null = null

  const tag = TAG.exec(rest)
  if (tag !== null) {
    area = tag[1] ?? null
    rest = rest.replace(tag[0], ' ')
  }
  const hours = HOURS.exec(rest)
  if (hours !== null) {
    minutes = Math.round(Number(hours[1]) * 60)
    rest = rest.replace(hours[0], ' ')
  }
  const mins = MINUTES.exec(rest)
  if (mins !== null) {
    minutes = (minutes ?? 0) + Number(mins[1])
    rest = rest.replace(mins[0], ' ')
  }
  if (minutes !== null && (minutes < 1 || minutes > MAX_BLOCK_MINUTES)) minutes = null

  const title = rest.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_CHARS)
  if (title === '') return null
  return { title, minutes, area }
}
