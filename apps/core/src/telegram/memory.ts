// Silas's memory in Telegram (#152, ADR-0076), with no AI at all:
// - /memory [portal] [page]: pinned facts first, then the newest, 10 a page and numbered, each
//   with a Forget button, and More for the next page. A fact whose class may not go to Telegram
//   (#112, the store's policy) is counted, never shown ("3 more in the hub").
// - "forget …": a plain message that starts with "forget" is matched against the facts by its
//   keywords before Silas sees it. One match is shown with Forget and Cancel; several are numbered
//   with a button each and Forget all; none sends the message on to Silas as usual, so "forget
//   it, lights off" still works. "Forget the rule about …" is the rules' (Silas's) to answer.
// Nothing is forgotten here: every button is one of core's questions (`memory-pick`, its row
// holding fact ids and their words' digests, never the words), and only a press of it forgets,
// and only facts whose words are still the ones shown. Button data carries a fact's id or the
// question's row, never a fact's text.
import { MAX_BUTTON_DATA_BYTES } from '@silas/sdk'
import {
  FORGET_ALL,
  FORGET_ONE,
  forgetPayload,
  MAX_PICKS,
  MEMORY_PICK_KIND,
  PICK_LETTERS,
  shownTo,
} from '../assistant/memory-forget.ts'
import { CANCEL, type ConfirmService } from '../confirm/service.ts'
import { GENERAL, type MemoryFact } from '../memory/fact.ts'
import type { MemoryStore } from '../memory/store.ts'
import type { Button } from './client.ts'
import { CORE_CALLBACK, esc, type Reply } from './format.ts'

/** What /memory and "forget …" read: the facts, and the portals' names for their headings. */
export interface MemoryDoor {
  /** `forget` only for the question's handler, which runs on a press. */
  store: Pick<MemoryStore, 'get' | 'list' | 'forget'>
  /** The running portals, in plugin order: `/memory <portal>` takes an id or a name. */
  portals: () => readonly { id: string; name: string }[]
}

/** Facts on one /memory page. */
export const MEMORY_PAGE = 10
/** Buttons in one row under a list. */
const ROW = 5

const utf8 = new TextEncoder()
const fits = (data: string): boolean => utf8.encode(data).length <= MAX_BUTTON_DATA_BYTES

const facts = (n: number): string => `${String(n)} ${n === 1 ? 'fact' : 'facts'}`

/** Pinned first, then the newest (the most recently made or confirmed), then the newest id. */
const byRecent = (a: MemoryFact, b: MemoryFact): number =>
  a.pinned !== b.pinned
    ? a.pinned
      ? -1
      : 1
    : b.lastConfirmedAt.localeCompare(a.lastConfirmedAt) || b.id.localeCompare(a.id)

const nameOf = (door: MemoryDoor, portal: string): string =>
  portal === GENERAL ? 'General' : (door.portals().find((p) => p.id === portal)?.name ?? portal)

/** A portal named by its id or its name, any case, or `general`; null when none is. */
function portalNamed(door: MemoryDoor, words: string): string | null {
  const w = words.toLowerCase()
  if (w === GENERAL) return GENERAL
  return door.portals().find((p) => p.id === w || p.name.toLowerCase() === w)?.id ?? null
}

/** A fact's line: its number, a pin, its words, its portal when the list has several, stale. */
const factLine = (door: MemoryDoor, f: MemoryFact, n: number, withPortal: boolean): string =>
  `${f.pinned ? '📌 ' : ''}${String(n)}. ${esc(f.text)}` +
  (withPortal ? ` · <i>${esc(nameOf(door, f.portal))}</i>` : '') +
  (f.stale ? ' <i>(stale)</i>' : '')

const rows = (buttons: readonly Button[]): Button[][] => {
  const out: Button[][] = []
  for (let i = 0; i < buttons.length; i += ROW) out.push(buttons.slice(i, i + ROW))
  return out
}

const USAGE = 'Usage: /memory [portal] [page], such as /memory general 2'
const HUB = 'in the hub'

/**
 * /memory's answer: a page of facts with Forget buttons and More, or the question for one fact
 * when a Forget button sent `/memory forget <id>`. Without core's questions, the list has no
 * Forget buttons.
 */
export async function memoryReply(
  door: MemoryDoor,
  confirms: ConfirmService | null,
  arg: string,
): Promise<Reply> {
  const words = arg
    .trim()
    .split(/\s+/)
    .filter((w) => w !== '')
  if (words[0]?.toLowerCase() === 'forget') {
    const id = words[1]
    if (id === undefined || words.length > 2) return { text: USAGE }
    return await forgetOne(door, confirms, id)
  }
  let page = 1
  const last = words.at(-1)
  if (last !== undefined && /^\d{1,4}$/.test(last)) {
    page = Math.max(1, Number(last))
    words.pop()
  }
  const asked = words.join(' ')
  const portal = asked === '' ? null : portalNamed(door, asked)
  if (asked !== '' && portal === null) {
    return { text: `No portal called "${esc(asked)}". ${USAGE}` }
  }
  const filter = portal === null ? {} : { portal }
  const every = await door.store.list(filter)
  const shown = (await door.store.list({ ...filter, to: 'telegram' })).sort(byRecent)
  const hidden = every.length - shown.length
  const scope = portal === null ? '' : ` · ${esc(nameOf(door, portal))}`
  const hubLine = hidden > 0 ? [`${String(hidden)} more ${HUB}.`] : []
  if (shown.length === 0) {
    const none =
      hidden > 0
        ? `Nothing I can show here: ${facts(hidden)} ${HUB}.`
        : `Nothing in memory${portal === null ? '' : ` for ${esc(nameOf(door, portal))}`} yet. Say "remember …" to keep a fact.`
    return { text: none }
  }
  const from = (page - 1) * MEMORY_PAGE
  const onPage = shown.slice(from, from + MEMORY_PAGE)
  if (onPage.length === 0) return { text: 'No more facts. /memory starts again.' }
  const lines = onPage.map((f, i) => factLine(door, f, from + i + 1, portal === null))
  const head = `<b>Memory</b>${scope}: ${String(from + 1)}–${String(from + onPage.length)} of ${facts(shown.length)}, pinned first, then the newest`
  const forget =
    confirms === null
      ? []
      : onPage
          .map((f, i) => ({
            text: `🗑 ${String(from + i + 1)}`,
            callback_data: `${CORE_CALLBACK}/memory forget ${f.id}`,
          }))
          .filter((b) => fits(b.callback_data))
  const next = `${CORE_CALLBACK}/memory ${portal === null ? '' : `${portal} `}${String(page + 1)}`
  const more = from + onPage.length < shown.length && fits(next)
  const foot =
    forget.length === 0 ? [] : ['Tap 🗑 to forget one: you confirm it with one more press.']
  return {
    text: [head, ...lines, ...hubLine, ...foot].join('\n'),
    buttons: [...rows(forget), ...(more ? [[{ text: 'More ▸', callback_data: next }]] : [])],
  }
}

/** One fact's question, from a Forget button under /memory: Forget and Cancel. */
async function forgetOne(
  door: MemoryDoor,
  confirms: ConfirmService | null,
  id: string,
): Promise<Reply> {
  const fact = await door.store.get(id)
  if (fact === undefined) return { text: 'That fact is gone already. /memory lists what I keep.' }
  if (!(await shownTo(door.store, fact, 'telegram'))) {
    return { text: `That fact is shown only ${HUB}: forget it there.` }
  }
  if (confirms === null) return { text: `Forget it ${HUB}.` }
  return await askOne(door, confirms, fact)
}

async function askOne(door: MemoryDoor, confirms: ConfirmService, f: MemoryFact): Promise<Reply> {
  const { id } = await confirms.question(MEMORY_PICK_KIND, forgetPayload([f]))
  return {
    text: `Forget this fact?\n<i>${esc(f.text)}</i> · ${esc(nameOf(door, f.portal))}`,
    buttons: confirms.buttons(MEMORY_PICK_KIND, id, [FORGET_ONE, CANCEL]),
  }
}

/** Words that say nothing about which fact: dropped before matching, as are words under 3 letters. */
const STOP: ReadonlySet<string> = new Set(
  (
    'the that this these those about what said say told tell you your know knew remember please ' +
    'fact facts memory from for and are was were been does did have has had with its all any ' +
    'some one everything anything something thing things which who where when there their they ' +
    'them not but just also ever can could would should will now again'
  ).split(' '),
)

/**
 * The keywords of a "forget …" message, or null when it isn't one core takes: it doesn't start
 * with "forget", it is "forget it …" (never mind), it is about a rule, or nothing is left to
 * match once the small words are dropped.
 */
export function forgetWords(text: string): string[] | null {
  const m = /^forget\b([\s\S]*)$/i.exec(text.trim())
  if (m === null) return null
  const rest = (m[1] ?? '').replace(/^[\s,:;.!-]+/, '')
  if (/^(?:about\s+)?it\b/i.test(rest) || /^(?:that|this)\b\s*(?:[,.!?;:]|$)/i.test(rest))
    return null
  if (/^(?:(?:the|that|my|this)\s+)?rules?\b/i.test(rest)) return null
  const words = (rest.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(
    (w) => w.length >= 3 && !STOP.has(w),
  )
  return words.length === 0 ? null : [...new Set(words)]
}

/** Every keyword is one of the fact's whole words; a plural keyword matches its singular. */
const matches = (keywords: readonly string[], text: string): boolean => {
  const words = new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
  return keywords.every(
    (k) => words.has(k) || (k.length > 3 && k.endsWith('s') && words.has(k.slice(0, -1))),
  )
}

/**
 * "forget …" (#152): the facts that hold every keyword, as a question with buttons, or null when
 * none does, so the message goes on to Silas. Facts whose class may not go to Telegram are
 * counted, never shown.
 */
export async function forgetReply(
  door: MemoryDoor,
  confirms: ConfirmService,
  keywords: readonly string[],
): Promise<Reply | null> {
  const found = (await door.store.list()).filter((f) => matches(keywords, f.text))
  if (found.length === 0) return null
  const may = new Set((await door.store.list({ to: 'telegram' })).map((f) => f.id))
  const shown = found.filter((f) => may.has(f.id)).sort(byRecent)
  const hidden = found.length - shown.length
  const hubLine =
    hidden === 0
      ? []
      : [
          hidden === 1
            ? `1 more fact matches, shown only ${HUB}.`
            : `${String(hidden)} more facts match, shown only ${HUB}.`,
        ]
  const [first] = shown
  if (first === undefined) {
    return { text: `That matches ${facts(hidden)} shown only ${HUB}: forget it there.` }
  }
  if (shown.length === 1) {
    const one = await askOne(door, confirms, first)
    return hubLine.length === 0 ? one : { ...one, text: [one.text, ...hubLine].join('\n') }
  }
  const picks = shown.slice(0, MAX_PICKS)
  const { id } = await confirms.question(MEMORY_PICK_KIND, forgetPayload(picks))
  const over = shown.length - picks.length
  const letters = PICK_LETTERS.slice(0, picks.length)
  return {
    text: [
      `<b>${String(shown.length)} facts match.</b> Forget which?`,
      ...picks.map((f, i) => factLine(door, f, i + 1, true)),
      ...(over > 0 ? [`…and ${String(over)} more: add a word to narrow it.`] : []),
      ...hubLine,
      `Forget all forgets the ${String(picks.length)} above. Nothing goes before you press.`,
    ].join('\n'),
    buttons: [
      ...confirms.buttons(MEMORY_PICK_KIND, id, letters.slice(0, ROW)),
      ...(letters.length > ROW ? confirms.buttons(MEMORY_PICK_KIND, id, letters.slice(ROW)) : []),
      ...confirms.buttons(MEMORY_PICK_KIND, id, [FORGET_ALL, CANCEL]),
    ],
  }
}
