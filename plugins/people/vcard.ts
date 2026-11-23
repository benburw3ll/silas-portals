// Reading a contacts file (vCard, .vcf, as iCloud, Google Contacts and Android export it) in the
// People body, so the file never leaves the PC whole: only a name, a nickname, a birthday and the
// contact details (#1129: addresses, phones, emails, web addresses, the company and an
// anniversary) come out of a card, by type. Every other property (notes, photos, custom fields)
// is skipped as it is read and never decoded. Also the import's plan, shared by the body's preview
// ("new", "fills a birthday", "already here") and `people.import` on the server, so the two can't
// drift. Widget-safe: no Node, no React. Linear in the file's size: a large file with thousands of
// cards and their photos reads in one pass, with no string built up line by line.
import {
  Birthday,
  MAX_DETAIL_CHARS,
  MAX_IMPORT_DETAILS,
  MAX_NAME_CHARS,
  MAX_NICKNAME_CHARS,
} from './contract.ts'
import type { DetailKind, ImportDetail, ImportPerson, Person } from './contract.ts'
import { detailKey, detailProblem, keptDetails, keptLabel, keptValue } from './detail-values.ts'
import { fold } from './match.ts'

/** What comes out of one card: nothing else of it, by type. */
export interface VcardPerson {
  name: string
  nickname: string | null
  birthday: Birthday | null
  /** At most MAX_IMPORT_DETAILS, each as kept and checked, in the card's order, no repeats. */
  details: ImportDetail[]
}

export interface VcardFile {
  people: VcardPerson[]
  /** Cards with no name (no FN, and an N with no names in it): left out. */
  noName: number
  /** People whose birthday could not be read, was an impossible day or a year still to come: they come in without one. */
  badBirthdays: number
}

/** The properties that become a detail (#1129), and the kind each becomes. */
const DETAIL_PROPS: ReadonlyMap<string, DetailKind> = new Map([
  ['ADR', 'address'],
  ['TEL', 'phone'],
  ['EMAIL', 'email'],
  ['URL', 'link'],
  ['ORG', 'other'],
  ['ANNIVERSARY', 'date'],
])

/** The only properties a card is read for. */
const WANTED = new Set(['FN', 'N', 'NICKNAME', 'BDAY', ...DETAIL_PROPS.keys()])

/** Types that say how a value is sent or ranked, not whose it is: never a label. */
const NOT_LABELS = new Set([
  'pref',
  'voice',
  'internet',
  'x400',
  'postal',
  'parcel',
  'dom',
  'intl',
  'quoted-printable',
  'base64',
  'b',
  '7bit',
  '8bit',
  'text',
  'uri',
])

/** A year before this is a placeholder for none: Apple writes 1604, with or without X-APPLE-OMIT-YEAR. */
const NO_YEAR_BEFORE = 1900

/** One line: its spaces trimmed and collapsed. */
const oneLine = (s: string): string => s.replace(/\s+/gu, ' ').trim()

/** Cut to `max` characters, never splitting a character in two (a surrogate pair). */
function cut(s: string, max: number): string {
  if (s.length <= max) return s
  const c = s.charCodeAt(max)
  const end = c >= 0xdc00 && c <= 0xdfff ? max - 1 : max
  return s.slice(0, end).trimEnd()
}

/** Splits a value at `sep`, leaving an escaped one (`\,`) in place. */
function splitValue(value: string, sep: string): string[] {
  const parts: string[] = []
  let start = 0
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]
    if (ch === '\\') i++
    else if (ch === sep) {
      parts.push(value.slice(start, i))
      start = i + 1
    }
  }
  parts.push(value.slice(start))
  return parts
}

/** A text value's escapes undone: `\,` `\;` `\\`, and `\n` as a space (a name is one line). */
const unescapeText = (value: string): string =>
  value.replace(/\\([\\,;nN])/gu, (_, c: string) => (c === 'n' || c === 'N' ? ' ' : c))

const HEX = /^[0-9A-Fa-f]{2}$/u

/** QUOTED-PRINTABLE bytes back to text in the property's CHARSET (UTF-8 unless it says). */
function decodeQuotedPrintable(value: string, charset: string | null): string {
  const bytes: number[] = []
  const encoder = new TextEncoder()
  for (let i = 0; i < value.length; i++) {
    const ch = value[i] ?? ''
    const hex = value.slice(i + 1, i + 3)
    if (ch === '=' && HEX.test(hex)) {
      bytes.push(parseInt(hex, 16))
      i += 2
    } else if (ch.charCodeAt(0) < 0x80) bytes.push(ch.charCodeAt(0))
    else bytes.push(...encoder.encode(ch))
  }
  try {
    return new TextDecoder(charset ?? 'utf-8').decode(new Uint8Array(bytes))
  } catch {
    return new TextDecoder().decode(new Uint8Array(bytes))
  }
}

/** A property's parameters, upper-cased names: `ENCODING=QUOTED-PRINTABLE`, a bare `QUOTED-PRINTABLE`. */
function readParams(params: readonly string[]): Map<string, string> {
  const map = new Map<string, string>()
  for (const p of params) {
    const eq = p.indexOf('=')
    if (eq < 0) map.set(p.toUpperCase(), '')
    else map.set(p.slice(0, eq).toUpperCase(), p.slice(eq + 1).replace(/^"|"$/gu, ''))
  }
  return map
}

/** Where a property's name and parameters end: the first ":" outside double quotes. */
function valueStart(line: string): number {
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '"') quoted = !quoted
    else if (ch === ':' && !quoted) return i
  }
  return -1
}

const DATE = /^(\d{4})-?(\d{2})-?(\d{2})$/u
const NO_YEAR_DATE = /^--(\d{2})-?(\d{2})$/u

/**
 * A BDAY value as a birthday: `19900415`, `1990-04-15` (a time after "T" ignored), `--0415` and
 * `--04-15` without a year, and Apple's placeholder year (`1604-04-15`, with or without
 * X-APPLE-OMIT-YEAR) as no year. Null for one that can't be read, an impossible day or a year
 * after `thisYear`.
 */
export function readBirthday(
  value: string,
  thisYear: number,
  omitYear: string | null = null,
): Birthday | null {
  const day = value.trim().split('T')[0] ?? ''
  let year: number | null = null
  let parts = NO_YEAR_DATE.exec(day)?.slice(1)
  if (parts === undefined) {
    const dated = DATE.exec(day)
    if (dated === null) return null
    const [, y = '', m = '', d = ''] = dated
    year = y === omitYear || Number(y) < NO_YEAR_BEFORE ? null : Number(y)
    parts = [m, d]
  }
  if (year !== null && year > thisYear) return null
  const checked = Birthday.safeParse({ month: Number(parts[0]), day: Number(parts[1]), year })
  return checked.success ? checked.data : null
}

/** A detail's escapes undone: `\,` `\;` `\:` `\\`, and `\n` as a new line (an address keeps them). */
const unescapeDetail = (value: string): string =>
  value.replace(/\\(.)/gu, (_, c: string) => (c === 'n' || c === 'N' ? '\n' : c))

/**
 * A property's types, lower-cased: `TYPE=HOME`, `TYPE=work,pref`, `type="cell"`, and vCard 2.1's
 * bare `HOME` (a parameter with no "=").
 */
function typesOf(params: readonly string[]): string[] {
  const types: string[] = []
  for (const p of params) {
    const eq = p.indexOf('=')
    const values =
      eq < 0
        ? [p]
        : p.slice(0, eq).toUpperCase() === 'TYPE'
          ? p
              .slice(eq + 1)
              .replace(/"/gu, '')
              .split(',')
          : []
    for (const v of values) types.push(v.trim().toLowerCase())
  }
  return types
}

/** The label from a property's types: the first that says whose it is ("Home", "Work", "Cell"). */
function labelOf(types: readonly string[]): string | null {
  const type = types.find((t) => t !== '' && !NOT_LABELS.has(t) && !t.startsWith('x-'))
  return type === undefined ? null : keptLabel(type.charAt(0).toUpperCase() + type.slice(1))
}

const pad = (n: number): string => String(n).padStart(2, '0')

/**
 * One detail from a property we want, or null for one that is empty, can't be read or isn't a
 * value its kind can hold: an address's parts joined into lines, a company's parts on one line,
 * an anniversary as YYYY-MM-DD or --MM-DD, and the rest as written, a phone's "tel:" left off.
 */
function readDetail(
  name: string,
  value: string,
  types: readonly string[],
  omitYear: string | null,
  thisYear: number,
): ImportDetail | null {
  const kind = DETAIL_PROPS.get(name)
  if (kind === undefined) return null
  let text: string
  let label = labelOf(types)
  if (name === 'ADR') {
    // box;extended;street;locality;region;code;country, each part maybe several values: a line each.
    text = splitValue(value, ';')
      .flatMap((p) => splitValue(p, ','))
      .map(unescapeDetail)
      .join('\n')
  } else if (name === 'ORG') {
    // company;unit;...: one line.
    text = splitValue(value, ';')
      .map((p) => unescapeDetail(p).trim())
      .filter((p) => p !== '')
      .join(', ')
    label = 'Work'
  } else if (name === 'ANNIVERSARY') {
    const day = readBirthday(value, thisYear, omitYear)
    if (day === null) return null
    text = `${day.year === null ? '-' : String(day.year)}-${pad(day.month)}-${pad(day.day)}`
    label = 'Anniversary'
  } else {
    text = unescapeDetail(value).replace(/^(tel|mailto):/iu, '')
  }
  const kept = keptValue(kind, cut(keptValue(kind, text), MAX_DETAIL_CHARS))
  return detailProblem(kind, kept) === null ? { kind, label, value: kept } : null
}

/** What one card has said so far: the first of each, and its details in order. */
interface Card {
  fn: string | null
  n: string | null
  nickname: string | null
  bday: { value: string; omitYear: string | null } | null
  details: ImportDetail[]
  /** The details' keys (detail-values.ts `detailKey`): a repeat is left out. */
  seen: Set<string>
}

/** A property being read that we want: its lines, still folded, and how its value is encoded. */
interface Prop {
  name: string
  parts: string[]
  qp: boolean
  charset: string | null
  omitYear: string | null
  /** Its types, lower-cased, for a detail's label. */
  types: string[]
}

function nameOf(card: Card): string {
  const fn = card.fn === null ? '' : oneLine(unescapeText(card.fn))
  if (fn !== '') return fn
  if (card.n === null) return ''
  // N is family;given;additional;prefix;suffix: the name as said is given, additional, family.
  const [family = '', given = '', additional = ''] = splitValue(card.n, ';')
  return oneLine(
    [given, additional, family]
      .map((p) => splitValue(p, ',').map(unescapeText).join(' '))
      .join(' '),
  )
}

/**
 * The people in a contacts file: each card's name (FN, else one built from N), its first
 * nickname, its birthday and its details (ADR, TEL, EMAIL, URL, ORG and ANNIVERSARY, labelled by
 * their types, at most MAX_IMPORT_DETAILS), trimmed and cut to the contract's limits so every one
 * passes `ImportPerson`. Lines are unfolded and QUOTED-PRINTABLE values decoded; nothing else of a
 * card is read. A card with no name is left out and counted; a birthday that can't be read, is an
 * impossible day or a year after `thisYear` is left off and counted. A detail its kind can't hold
 * (an email with no @, an anniversary that can't be read) and a repeat are left out.
 */
export function parseVcards(text: string, thisYear: number): VcardFile {
  const file: VcardFile = { people: [], noName: 0, badBirthdays: 0 }
  let card: Card | null = null
  let depth = 0
  let prop: Prop | null = null
  /** The last line ended a QUOTED-PRINTABLE soft break ("="): the next line goes on with it. */
  let softBreak = false

  const endCard = (c: Card) => {
    const name = cut(nameOf(c), MAX_NAME_CHARS)
    if (name === '') {
      file.noName++
      return
    }
    const nickname = c.nickname === null ? '' : cut(oneLine(c.nickname), MAX_NICKNAME_CHARS)
    const birthday = c.bday === null ? null : readBirthday(c.bday.value, thisYear, c.bday.omitYear)
    if (c.bday !== null && birthday === null) file.badBirthdays++
    file.people.push({
      name,
      nickname: nickname === '' ? null : nickname,
      birthday,
      details: c.details,
    })
  }

  const endProp = (p: Prop) => {
    if (card === null || depth !== 1) return
    const joined = p.parts.join('')
    const value = p.qp ? decodeQuotedPrintable(joined, p.charset) : joined
    if (p.name === 'FN' && card.fn === null && oneLine(value) !== '') card.fn = value
    else if (p.name === 'N' && card.n === null) card.n = value
    else if (p.name === 'NICKNAME' && card.nickname === null) {
      const first = splitValue(value, ',')
        .map(unescapeText)
        .find((v) => oneLine(v) !== '')
      if (first !== undefined) card.nickname = first
    } else if (p.name === 'BDAY' && card.bday === null) {
      card.bday = { value, omitYear: p.omitYear }
    } else if (card.details.length < MAX_IMPORT_DETAILS) {
      const detail = readDetail(p.name, value, p.types, p.omitYear, thisYear)
      const key = detail === null ? '' : detailKey(detail.kind, detail.value)
      if (detail !== null && !card.seen.has(key)) {
        card.seen.add(key)
        card.details.push(detail)
      }
    }
  }

  for (const line of text.split(/\r\n|\r|\n/u)) {
    // A QUOTED-PRINTABLE soft break: this line goes on with the value above, "=" dropped.
    if (softBreak) {
      if (prop !== null) {
        const last = prop.parts.length - 1
        prop.parts[last] = (prop.parts[last] ?? '').slice(0, -1)
        prop.parts.push(line)
      }
      softBreak = line.endsWith('=')
      continue
    }
    // A folded line goes on with the property above it (dropped unless it is one we want).
    const first = line.charCodeAt(0)
    if (first === 0x20 || first === 0x09) {
      prop?.parts.push(line.slice(1))
      continue
    }
    if (prop !== null) endProp(prop)
    prop = null
    const colon = valueStart(line)
    if (colon < 0) continue
    const [rawName = '', ...rawParams] = line.slice(0, colon).split(';')
    // "item1.BDAY" is BDAY in the group item1.
    const name = rawName.slice(rawName.lastIndexOf('.') + 1).toUpperCase()
    const value = line.slice(colon + 1)
    if (name === 'BEGIN' && value.trim().toUpperCase() === 'VCARD') {
      depth++
      if (depth === 1) {
        card = { fn: null, n: null, nickname: null, bday: null, details: [], seen: new Set() }
      }
      continue
    }
    if (name === 'END' && value.trim().toUpperCase() === 'VCARD') {
      if (depth === 1 && card !== null) endCard(card)
      if (depth === 1) card = null
      depth = Math.max(0, depth - 1)
      continue
    }
    const params = readParams(rawParams)
    const qp =
      params.get('ENCODING')?.toUpperCase() === 'QUOTED-PRINTABLE' || params.has('QUOTED-PRINTABLE')
    softBreak = qp && value.endsWith('=')
    if (!WANTED.has(name)) continue
    prop = {
      name,
      parts: [value],
      qp,
      charset: params.get('CHARSET') ?? null,
      omitYear: params.get('X-APPLE-OMIT-YEAR') ?? null,
      types: DETAIL_PROPS.has(name) ? typesOf(rawParams) : [],
    }
  }
  if (prop !== null) endProp(prop)
  if (card !== null) endCard(card)
  return file
}

// ---------------------------------------------------------------------------------------------
// The import's plan

/** What the plan reads of a person already here. */
export type KnownPerson = Pick<Person, 'id' | 'name' | 'nickname' | 'birthday'>

/**
 * What one row of an import does, row for row. Each carries the details the file brings for its
 * person (#1129), the rows of one person merged and their repeats left out: a person new to the
 * portal gets them all, and one already here gets those they have none of the same kind and value
 * (the server knows which; the plan doesn't). A row that speaks for nobody here carries none.
 */
export type ImportStep =
  /** A person new to the portal, with what the file had (null for none). */
  | {
      kind: 'add'
      name: string
      nickname: string | null
      birthday: Birthday | null
      details: ImportDetail[]
    }
  /** Fills what the one person by that name lacks: null leaves that field as it is. */
  | {
      kind: 'fill'
      personId: string
      nickname: string | null
      birthday: Birthday | null
      details: ImportDetail[]
    }
  /**
   * Changes no field: the person has them all already, or has their own (never overwritten). The
   * person's id, or null for a name an earlier row of the same import already speaks for.
   */
  | { kind: 'skip'; personId: string | null; details: ImportDetail[] }

/** How names are compared: case, spacing and accents aside. */
const nameKey = (name: string): string => fold(name).replace(/\s+/gu, '')

const asBirthday = (b: ImportPerson['birthday']): Birthday | null =>
  b == null ? null : { month: b.month, day: b.day, year: b.year ?? null }

/** The row's birthday is the person's: the same day, and the row's year (if any) the same. */
const holdsBirthday = (have: Birthday | null, row: Birthday): boolean =>
  have !== null &&
  have.month === row.month &&
  have.day === row.day &&
  (row.year === null || row.year === have.year)

/** Everything the row brings, the person has already. */
const holds = (p: KnownPerson, row: { nickname: string | null; birthday: Birthday | null }) =>
  (row.birthday === null || holdsBirthday(p.birthday, row.birthday)) &&
  (row.nickname === null || (p.nickname !== null && fold(p.nickname) === fold(row.nickname)))

/**
 * What importing `rows` would do, one step per row in the same order, against the people already
 * here (archived people included). A name that is exactly one person's only fills the birthday or
 * nickname that person lacks, never overwriting one; a name that is nobody's is added. A name
 * that is several people's is added too, unless one of them has everything the row brings
 * already, so importing the same file twice adds no one the second time. Rows of one import with
 * the same name are one person unless their birthdays differ in the month or the day: the first
 * row speaks for that person, later ones only fill what it lacks and are skipped. A row whose
 * birthday differs is another person, planned on its own: added like any other, but skipped when
 * the name is exactly one person's here (that person is the first row's, never overwritten). Each
 * step carries its person's details from every row (ImportStep), checked as people.setDetail
 * checks them. The body plans the ticked rows to label them as the server will.
 */
export function planImport(
  known: readonly KnownPerson[],
  rows: readonly ImportPerson[],
): ImportStep[] {
  const byName = new Map<string, KnownPerson[]>()
  for (const p of known) {
    const key = nameKey(p.name)
    const list = byName.get(key)
    if (list === undefined) byName.set(key, [p])
    else list.push(p)
  }

  // The people the rows name: per name, one for each birthday that differs from the others'.
  interface FilePerson {
    name: string
    nickname: string | null
    birthday: Birthday | null
    /** Every row's details, checked, with no repeats. */
    details: ImportDetail[]
    seen: Set<string>
    /** The row that speaks for them. */
    first: number
  }
  const clash = (a: Birthday | null, b: Birthday | null) =>
    a !== null && b !== null && (a.month !== b.month || a.day !== b.day)
  const take = (p: FilePerson, details: ImportPerson['details']) => {
    for (const d of keptDetails(details, MAX_IMPORT_DETAILS)) {
      const key = detailKey(d.kind, d.value)
      if (p.seen.has(key)) continue
      p.seen.add(key)
      p.details.push(d)
    }
  }
  const inFile = new Map<string, FilePerson[]>()
  const ofRow = rows.map((r, i): FilePerson => {
    const key = nameKey(r.name)
    const nickname = r.nickname == null || oneLine(r.nickname) === '' ? null : oneLine(r.nickname)
    const birthday = asBirthday(r.birthday)
    const list = inFile.get(key) ?? []
    const same = list.find((p) => !clash(p.birthday, birthday))
    if (same !== undefined) {
      same.nickname ??= nickname
      same.birthday ??= birthday
      take(same, r.details)
      return same
    }
    const fresh: FilePerson = {
      name: oneLine(r.name),
      nickname,
      birthday,
      details: [],
      seen: new Set(),
      first: i,
    }
    take(fresh, r.details)
    inFile.set(key, [...list, fresh])
    return fresh
  })

  return rows.map((r, i): ImportStep => {
    const person = ofRow[i]
    if (person?.first !== i) return { kind: 'skip', personId: null, details: [] }
    const key = nameKey(r.name)
    const { name, nickname, birthday, details } = person
    const matches = byName.get(key) ?? []
    const [only] = matches
    if (only !== undefined && matches.length === 1) {
      // Another person of the file by that name: the one here is the first's, never theirs.
      if (inFile.get(key)?.[0] !== person) return { kind: 'skip', personId: only.id, details: [] }
      const fillBirthday = only.birthday === null ? birthday : null
      const fillNickname = only.nickname === null ? nickname : null
      return fillBirthday === null && fillNickname === null
        ? { kind: 'skip', personId: only.id, details }
        : {
            kind: 'fill',
            personId: only.id,
            nickname: fillNickname,
            birthday: fillBirthday,
            details,
          }
    }
    const twin = matches.find((p) => holds(p, person))
    return twin === undefined
      ? { kind: 'add', name, nickname, birthday, details }
      : { kind: 'skip', personId: twin.id, details }
  })
}

/** A step as the body's preview says it. */
export function stepLabel(step: ImportStep): string {
  if (step.kind === 'add') return 'new'
  if (step.kind === 'skip') return 'already here'
  return step.birthday === null ? 'fills a nickname' : 'fills a birthday'
}
