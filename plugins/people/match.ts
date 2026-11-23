// Finding a person by any words the owner remembers, shared by `people.find`, the `/people`
// command and the widget's search box, so Silas and the box can't drift. Each word of the query,
// in any order, is the start of a word in the person's name, nickname, circle, how the owner
// knows them or one of their notes; case and accents don't count ("cafe" finds "Café"). Plain
// code over the portal's own rows: a home keeps hundreds of people, not millions, so no index.
// Widget-safe: no Node, no React.
import { FIND_LIMIT, MATCH_FIELDS, SNIPPET_CHARS } from './contract.ts'
import type { MatchField, Note, Person, PersonHit } from './contract.ts'

/** For comparing: lowercase with accents stripped, so "Café" and "cafe" are the same word. */
export const fold = (text: string): string =>
  text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')

const cmp = (a: string, b: string): number => {
  if (a === b) return 0
  return a < b ? -1 : 1
}

/** Two names in the order lists show them: case and accents aside first, then as written. */
export const compareNames = (a: string, b: string): number => cmp(fold(a), fold(b)) || cmp(a, b)

const SPLIT = /[^\p{L}\p{N}]+/u

/** A query's words: folded, split at anything that is not a letter or a digit, each once. */
export function queryWords(query: string): string[] {
  return [
    ...new Set(
      fold(query)
        .split(SPLIT)
        .filter((w) => w !== ''),
    ),
  ]
}

/** One word of a field: where it starts in the text, and the folded forms a query word may start. */
interface Word {
  at: number
  keys: string[]
}

/** A word, with the apostrophes, dots and hyphens inside it: "O'Brien", "Mary-Jane", "St.John". */
const TOKEN = /[\p{L}\p{N}\p{M}]+(?:['’.-][\p{L}\p{N}\p{M}]+)*/gu

/** "O'Brien" is found by "o", "brien" and "obrien". */
function wordsOf(text: string): Word[] {
  const words: Word[] = []
  for (const m of text.matchAll(TOKEN)) {
    const keys = fold(m[0])
      .split(SPLIT)
      .filter((k) => k !== '')
    if (keys.length > 1) keys.push(keys.join(''))
    words.push({ at: m.index, keys })
  }
  return words
}

const has = (words: readonly Word[], q: string): boolean =>
  words.some((w) => w.keys.some((k) => k.startsWith(q)))

/** Where a match ranks: a name or nickname, then the circle or how they met, then a note. */
const TIER: Record<MatchField, number> = { name: 0, nickname: 0, circle: 1, howMet: 1, note: 2 }

/** One run of spaces, no line breaks: how a note reads in one line. */
const squash = (text: string): string => text.replace(/\s+/gu, ' ').trim()

const newestFirst = (a: Note, b: Note): number =>
  cmp(b.createdAt, a.createdAt) || cmp(b.day, a.day) || cmp(b.id, a.id)

const ELLIPSIS = '…'
/** How much of a long note is kept before the word that matched. */
const LEAD = 30

/** A cut that never splits a character in two (a surrogate pair). */
const whole = (text: string, i: number): number => {
  const c = text.charCodeAt(i)
  return c >= 0xdc00 && c <= 0xdfff ? i - 1 : i
}

/**
 * A note in at most SNIPPET_CHARS, cut at words and marked with "…" where it was cut, keeping the
 * word that matched (at `at`) in view: a late match starts the snippet a little before it.
 */
export function snippetOf(text: string, at = 0): string {
  if (text.length <= SNIPPET_CHARS) return text
  let start = 0
  if (at > SNIPPET_CHARS - 2 * LEAD) {
    const space = text.lastIndexOf(' ', at - LEAD)
    start = whole(text, space >= 0 && at - space <= 2 * LEAD ? space + 1 : at - LEAD)
  }
  const head = start > 0 ? ELLIPSIS : ''
  const room = SNIPPET_CHARS - head.length
  if (text.length - start <= room) return head + text.slice(start)
  let end = start + room - ELLIPSIS.length
  const space = text.lastIndexOf(' ', end)
  if (space > at) end = space
  return `${head}${text.slice(start, whole(text, end)).trimEnd()}${ELLIPSIS}`
}

function matchPerson(
  person: Person,
  notes: readonly Note[],
  qs: readonly string[],
): PersonHit | null {
  const fields: [MatchField, Word[]][] = [
    ['name', wordsOf(person.name)],
    ['nickname', wordsOf(person.nickname ?? '')],
    ['circle', wordsOf(person.circle ?? '')],
    ['howMet', wordsOf(person.howMet ?? '')],
  ]
  // Notes are read only when a word is not in the fields above, newest first for the snippet.
  let noteWords: { text: string; words: Word[] }[] | null = null
  const inNotes = (): { text: string; words: Word[] }[] => {
    noteWords ??= [...notes].sort(newestFirst).map((n) => {
      const text = squash(n.text)
      return { text, words: wordsOf(text) }
    })
    return noteWords
  }

  let best: MatchField = 'note'
  for (const q of qs) {
    const field = fields.find(([, words]) => has(words, q))?.[0]
    if (field === undefined && !inNotes().some((n) => has(n.words, q))) return null
    if (field !== undefined && MATCH_FIELDS.indexOf(field) < MATCH_FIELDS.indexOf(best)) {
      best = field
    }
  }

  let snippet: string | null = null
  if (best === 'note') {
    for (const n of inNotes()) {
      const word = n.words.find((w) => qs.some((q) => w.keys.some((k) => k.startsWith(q))))
      if (word !== undefined) {
        snippet = snippetOf(n.text, word.at)
        break
      }
    }
  }
  return {
    id: person.id,
    name: person.name,
    nickname: person.nickname,
    circle: person.circle,
    howMet: person.howMet,
    birthday: person.birthday,
    matched: best,
    snippet,
  }
}

export interface MatchOptions {
  /** Also look among archived people. */
  archived?: boolean
  /** At most this many hits: FIND_LIMIT unless set; the widget passes Infinity. */
  limit?: number
}

/**
 * The people a query finds, best first: every word of the query must start a word somewhere in
 * the person's name, nickname, circle, how the owner knows them or a note (different words may
 * match in different places). A name or nickname hit ranks first, then a circle or how they met,
 * then a note; ties by name. `matched` says the best place; `snippet` is the newest matching note,
 * cut to SNIPPET_CHARS, only when `matched` is a note. A query with no words finds nobody.
 */
export function matchPeople(
  people: readonly Person[],
  notes: readonly Note[],
  query: string,
  opts: MatchOptions = {},
): PersonHit[] {
  const qs = queryWords(query)
  if (qs.length === 0) return []
  const notesOf = new Map<string, Note[]>()
  for (const n of notes) {
    const list = notesOf.get(n.personId)
    if (list === undefined) notesOf.set(n.personId, [n])
    else list.push(n)
  }
  const found: PersonHit[] = []
  for (const person of people) {
    if (person.archivedAt !== null && opts.archived !== true) continue
    const hit = matchPerson(person, notesOf.get(person.id) ?? [], qs)
    if (hit !== null) found.push(hit)
  }
  found.sort(
    (a, b) => TIER[a.matched] - TIER[b.matched] || compareNames(a.name, b.name) || cmp(a.id, b.id),
  )
  return found.slice(0, opts.limit ?? FIND_LIMIT)
}
