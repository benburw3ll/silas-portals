// People's rows: people, circles, notes and the reads of details (details.ts writes them), through
// awaited ctx.db calls only.
// Every change emits people.updated for the widget; the named events carry ids, switches, enums
// and times only. Ids are UUIDv7 (ADR-0020); times come from ctx.now(), days from ctx.dayOf().
// Writes that land together go in one ctx.db.batch: a person with their first note and a circle
// the call names, a person with every note, detail and gift idea, a circle with its people's places.
// Logs carry ids and counts, never a name, a how-met, a note or a detail.
import { ActionError, type PluginContext } from '@silas/sdk'
import { and, asc, desc, eq, gte, isNull, sql, type SQL } from 'drizzle-orm'
import { randomUUIDv7 } from 'node:crypto'
import {
  added,
  BirthdayInput,
  DETAIL_KINDS,
  MAX_NOTES_SHOWN,
  noted,
  PERSON_SOURCES,
  updated,
  type Circle,
  type Detail,
  type Note,
  type NoteKind,
  type Person,
  type PersonCard,
  type PersonSource,
} from '../contract.ts'
import { kindOrder } from '../detail-values.ts'
import { fold, queryWords } from '../match.ts'
import { circles, details, giftIdeas, notes, people } from './schema.ts'

export type PersonRow = typeof people.$inferSelect
export type CircleRow = typeof circles.$inferSelect
export type NoteRow = typeof notes.$inferSelect
export type DetailRow = typeof details.$inferSelect

/** The widget reads again on this, and core asks for the terms again (#140). */
export function changed(ctx: PluginContext): void {
  ctx.emit(updated, { at: ctx.now().toISOString() })
}

export const personNotFound = () =>
  new ActionError('not_found', 'No person with that id. Find them with people_find first.', 404)
const circleNotFound = () =>
  new ActionError(
    'not_found',
    'No circle with that id. List the circles with people_circles first.',
    404,
  )

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A name on one line: its spaces trimmed and collapsed. */
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()

/**
 * A circle name's key: its words in lower case, split on spaces and punctuation, so "Family",
 * "family" and " FAMILY " are one circle and "Book-club" is "Book club". Two circles never share
 * a key (the unique index on `name_key`).
 */
export function circleKey(name: string): string {
  const folded = name.normalize('NFKC').toLowerCase()
  const words = folded.split(/[\s\p{P}]+/u).filter((w) => w !== '')
  return words.length > 0 ? words.join(' ') : folded.trim()
}

/** Names sort the owner's way, case and accents aside; the id breaks a tie. */
const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true })
const byName = (a: PersonRow, b: PersonRow) =>
  collator.compare(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

// ---------------------------------------------------------------------------------------------
// Shapes

/** A row as the contract has it, with its circle's name (null for a person in no circle). */
export function toPerson(row: PersonRow, circle: string | null): Person {
  const source = PERSON_SOURCES.find((s) => s === row.source) ?? 'widget'
  return {
    id: row.id,
    name: row.name,
    nickname: row.nickname,
    circleId: circle === null ? null : row.circleId,
    circle,
    howMet: row.howMet,
    metOn: row.metOn,
    birthday:
      row.birthdayMonth === null || row.birthdayDay === null
        ? null
        : { month: row.birthdayMonth, day: row.birthdayDay, year: row.birthYear },
    remind: row.remind,
    source,
    archivedAt: row.archivedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export function toNote(row: NoteRow): Note {
  return {
    id: row.id,
    personId: row.personId,
    text: row.text,
    kind: row.kind === 'gift' ? 'gift' : 'note',
    day: row.day,
    createdAt: row.createdAt,
  }
}

export function toDetail(row: DetailRow): Detail {
  return {
    id: row.id,
    personId: row.personId,
    kind: DETAIL_KINDS.find((k) => k === row.kind) ?? 'other',
    label: row.label,
    value: row.value,
    sort: row.sort,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export function toCircle(row: CircleRow, count: number): Circle {
  return { id: row.id, name: row.name, sort: row.sort, count }
}

// ---------------------------------------------------------------------------------------------
// Reads

/** Every circle in the owner's order. */
export async function circleRows(ctx: PluginContext): Promise<CircleRow[]> {
  return await ctx.db.select().from(circles).orderBy(asc(circles.sort), asc(circles.name))
}

/** A circle by its id, or by its name in any case and spacing. */
export async function findCircle(ctx: PluginContext, ref: string): Promise<CircleRow | undefined> {
  const list = await circleRows(ctx)
  const key = circleKey(ref)
  return list.find((c) => c.id === ref) ?? list.find((c) => c.nameKey === key)
}

const circleNames = async (ctx: PluginContext) =>
  new Map((await circleRows(ctx)).map((c) => [c.id, c.name]))

export async function personRow(ctx: PluginContext, id: string): Promise<PersonRow | undefined> {
  const [row] = await ctx.db.select().from(people).where(eq(people.id, id))
  return row
}

async function mustPersonRow(ctx: PluginContext, id: string): Promise<PersonRow> {
  const row = await personRow(ctx, id)
  if (row === undefined) throw personNotFound()
  return row
}

/** One person with their circle's name; undefined for an unknown id. */
export async function loadPerson(ctx: PluginContext, id: string): Promise<Person | undefined> {
  const row = await personRow(ctx, id)
  if (row === undefined) return undefined
  const circle = row.circleId === null ? undefined : await findCircleById(ctx, row.circleId)
  return toPerson(row, circle?.name ?? null)
}

async function findCircleById(ctx: PluginContext, id: string): Promise<CircleRow | undefined> {
  const [row] = await ctx.db.select().from(circles).where(eq(circles.id, id))
  return row
}

/**
 * Everyone, by name, each with their circle's name. Archived people only with `archived`; only
 * one circle's people with `circleId`.
 */
export async function loadPeople(
  ctx: PluginContext,
  opts: { archived?: boolean | undefined; circleId?: string | undefined } = {},
): Promise<Person[]> {
  const rows = await ctx.db
    .select()
    .from(people)
    .where(
      and(
        opts.archived === true ? undefined : isNull(people.archivedAt),
        opts.circleId === undefined ? undefined : eq(people.circleId, opts.circleId),
      ),
    )
  const names = await circleNames(ctx)
  return rows
    .sort(byName)
    .map((r) => toPerson(r, r.circleId === null ? null : (names.get(r.circleId) ?? null)))
}

/** Notes newest first: one person's, or everyone's; `limit` caps how many. */
export async function loadNotes(
  ctx: PluginContext,
  personId?: string,
  limit?: number,
): Promise<Note[]> {
  const query = ctx.db
    .select()
    .from(notes)
    .where(personId === undefined ? undefined : eq(notes.personId, personId))
    .orderBy(desc(notes.createdAt), desc(notes.id))
  const rows = limit === undefined ? await query : await query.limit(limit)
  return rows.map(toNote)
}

export async function noteRow(ctx: PluginContext, id: string): Promise<NoteRow | undefined> {
  const [row] = await ctx.db.select().from(notes).where(eq(notes.id, id))
  return row
}

/** How many notes one person has. */
export async function noteCount(ctx: PluginContext, personId: string): Promise<number> {
  const [row] = await ctx.db
    .select({ n: sql<number>`count(*)` })
    .from(notes)
    .where(eq(notes.personId, personId))
  return row?.n ?? 0
}

/** One person's details: by kind in DETAIL_KINDS' order, then their own order. */
export async function loadDetails(ctx: PluginContext, personId: string): Promise<Detail[]> {
  const rows = await ctx.db.select().from(details).where(eq(details.personId, personId))
  return rows
    .sort(
      (a, b) =>
        kindOrder(a.kind) - kindOrder(b.kind) ||
        a.sort - b.sort ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    )
    .map(toDetail)
}

export async function detailRow(ctx: PluginContext, id: string): Promise<DetailRow | undefined> {
  const [row] = await ctx.db.select().from(details).where(eq(details.id, id))
  return row
}

/** How many details one person has. */
export async function detailCount(ctx: PluginContext, personId: string): Promise<number> {
  const [row] = await ctx.db
    .select({ n: sql<number>`count(*)` })
    .from(details)
    .where(eq(details.personId, personId))
  return row?.n ?? 0
}

/**
 * One person with their details, their newest notes (at most MAX_NOTES_SHOWN) and how many notes
 * they have. Only people.get answers details: the lists, the search and the views never do.
 */
export async function loadCard(ctx: PluginContext, id: string): Promise<PersonCard> {
  const person = await loadPerson(ctx, id)
  if (person === undefined) throw personNotFound()
  return {
    ...person,
    details: await loadDetails(ctx, id),
    notes: await loadNotes(ctx, id, MAX_NOTES_SHOWN),
    noteCount: await noteCount(ctx, id),
  }
}

/** The circles in the owner's order with how many people each holds, archived people aside. */
export async function loadCircles(
  ctx: PluginContext,
): Promise<{ circles: Circle[]; noCircle: number }> {
  const counts = await ctx.db
    .select({ circleId: people.circleId, n: sql<number>`count(*)` })
    .from(people)
    .where(isNull(people.archivedAt))
    .groupBy(people.circleId)
  const byCircle = new Map(counts.map((c) => [c.circleId, c.n]))
  return {
    circles: (await circleRows(ctx)).map((c) => toCircle(c, byCircle.get(c.id) ?? 0)),
    noCircle: byCircle.get(null) ?? 0,
  }
}

async function circleCount(ctx: PluginContext, id: string): Promise<number> {
  const [row] = await ctx.db
    .select({ n: sql<number>`count(*)` })
    .from(people)
    .where(and(eq(people.circleId, id), isNull(people.archivedAt)))
  return row?.n ?? 0
}

/**
 * One-word names that are also everyday English words: given names, months and the like. A
 * message that names a portal gets that portal's tools alone (core's select.ts), so a person
 * nicknamed "Will" would send "what will I eat tonight" to People and nowhere else. Left out of
 * the terms, such a message goes to core's router, which still finds People by its description
 * when the message is about someone. Folded (match.ts `fold`); keep it short.
 */
const COMMON_WORDS: ReadonlySet<string> = new Set([
  'will',
  'may',
  'mark',
  'grace',
  'hope',
  'joy',
  'rose',
  'art',
  'bill',
  'pat',
  'max',
  'jack',
  'frank',
  'guy',
  'ray',
  'dawn',
  'june',
  'april',
  'august',
  'summer',
  'sunny',
])
/** A one-word term needs at least this many letters. */
const MIN_ONE_WORD_TERM = 3

/** Whether a name, nickname or circle name is safe to name the portal by on its own. */
function safeTerm(term: string): boolean {
  const words = queryWords(term)
  if (words.length >= 2) return true
  const [word] = words
  return word !== undefined && word.length >= MIN_ONE_WORD_TERM && !COMMON_WORDS.has(fold(word))
}

/**
 * The words from the owner's data that mean this portal (#140): every name and nickname of the
 * people not archived, and every circle's name, each once, leaving out a one-word one that is
 * short or an everyday word (COMMON_WORDS).
 */
export async function personTerms(ctx: PluginContext): Promise<string[]> {
  const rows = await ctx.db
    .select({ name: people.name, nickname: people.nickname })
    .from(people)
    .where(isNull(people.archivedAt))
  const names = rows.flatMap((r) => (r.nickname === null ? [r.name] : [r.name, r.nickname]))
  const all = [...names, ...(await circleRows(ctx)).map((c) => c.name)]
  return [...new Set(all.filter(safeTerm))]
}

// ---------------------------------------------------------------------------------------------
// Circles a person names

/**
 * The circle a person's row takes for a name: an existing one's id, or, for a name that is no
 * circle yet, the statement that makes it and the id as a subquery, so the circle and the person
 * land in one batch and a circle made meanwhile under the same name is the one they join.
 */
async function circleFor(
  ctx: PluginContext,
  ref: string,
  at: string,
): Promise<{ id: string | SQL; make: ReturnType<typeof makeCircle> | null }> {
  const found = await findCircle(ctx, ref)
  if (found !== undefined) return { id: found.id, make: null }
  const name = oneLine(ref)
  // An id that names no circle (deleted since) never becomes a circle called by that id.
  if (UUID.test(name)) throw circleNotFound()
  const key = circleKey(name)
  return {
    id: sql`(SELECT ${circles.id} FROM ${circles} WHERE ${circles.nameKey} = ${key})`,
    make: makeCircle(ctx, name, key, at),
  }
}

/** Inserts a circle at the end of the order, unless one has its key already. */
function makeCircle(ctx: PluginContext, name: string, key: string, at: string) {
  return ctx.db
    .insert(circles)
    .values({
      id: randomUUIDv7(),
      name,
      nameKey: key,
      sort: sql`(SELECT coalesce(max(${circles.sort}), -1) + 1 FROM ${circles})`,
      createdAt: at,
      updatedAt: at,
    })
    .onConflictDoNothing({ target: circles.nameKey })
}

// ---------------------------------------------------------------------------------------------
// People

export interface NewPerson {
  name: string
  nickname?: string | undefined
  circle?: string | undefined
  howMet?: string | undefined
  metOn?: string | undefined
  birthday?: BirthdayInput | undefined
  note?: string | undefined
}

export interface PersonPatch {
  name?: string | undefined
  nickname?: string | null | undefined
  circle?: string | null | undefined
  howMet?: string | null | undefined
  metOn?: string | null | undefined
  birthday?: BirthdayInput | null | undefined
  remind?: boolean | undefined
  archived?: boolean | undefined
}

/** A birthday's columns: a year left out is null, never invented. */
function birthdayColumns(b: BirthdayInput | null) {
  if (b === null) return { birthdayMonth: null, birthdayDay: null, birthYear: null }
  const checked = BirthdayInput.safeParse(b)
  if (!checked.success) {
    throw new ActionError('bad_birthday', checked.error.issues[0]?.message ?? 'Not a birthday.')
  }
  return { birthdayMonth: b.month, birthdayDay: b.day, birthYear: b.year ?? null }
}

const trimmedOrNull = (s: string | null | undefined) => {
  const t = s?.trim()
  return t === undefined || t === '' ? null : t
}

/** Adds a person, with the circle they name and a first note, in one batch. */
export async function addPerson(
  ctx: PluginContext,
  input: NewPerson,
  source: PersonSource,
): Promise<Person> {
  const at = ctx.now().toISOString()
  const name = oneLine(input.name)
  if (name === '') throw new ActionError('blank_name', 'A person needs a name.')
  const circle = input.circle === undefined ? null : await circleFor(ctx, input.circle, at)
  const birthday = birthdayColumns(input.birthday ?? null)
  const id = randomUUIDv7()
  const noteText = trimmedOrNull(input.note)
  const noteId = noteText === null ? null : randomUUIDv7()
  await ctx.db.batch([
    ...(circle?.make == null ? [] : [circle.make]),
    ctx.db.insert(people).values({
      id,
      name,
      nickname: input.nickname === undefined ? null : oneLine(input.nickname) || null,
      circleId: circle?.id ?? null,
      howMet: trimmedOrNull(input.howMet),
      metOn: input.metOn ?? null,
      ...birthday,
      remind: true,
      source,
      archivedAt: null,
      createdAt: at,
      updatedAt: at,
    }),
    ...(noteId === null || noteText === null
      ? []
      : [
          ctx.db.insert(notes).values({
            id: noteId,
            personId: id,
            text: noteText,
            kind: 'note',
            day: ctx.dayOf(),
            createdAt: at,
            updatedAt: at,
          }),
        ]),
  ])
  const hasBirthday = birthday.birthdayMonth !== null
  ctx.emit(added, { personId: id, hasBirthday, source, at })
  if (noteId !== null) ctx.emit(noted, { personId: id, noteId, kind: 'note', at })
  ctx.log.info(
    {
      person: id,
      circle: circle !== null,
      circleMade: circle?.make != null,
      birthday: hasBirthday,
      note: noteId !== null,
      source,
    },
    'person added',
  )
  changed(ctx)
  const person = await loadPerson(ctx, id)
  if (person === undefined) throw new Error('the person added is not there')
  return person
}

/** Changes what the patch names; null clears a field. A new circle name makes the circle. */
export async function updatePerson(
  ctx: PluginContext,
  id: string,
  patch: PersonPatch,
): Promise<Person> {
  const row = await mustPersonRow(ctx, id)
  const at = ctx.now().toISOString()
  const name = patch.name === undefined ? undefined : oneLine(patch.name)
  if (name === '') throw new ActionError('blank_name', 'A person needs a name.')
  const circle =
    patch.circle === undefined || patch.circle === null
      ? null
      : await circleFor(ctx, patch.circle, at)
  const set = {
    ...(name === undefined ? {} : { name }),
    ...(patch.nickname === undefined
      ? {}
      : { nickname: patch.nickname === null ? null : oneLine(patch.nickname) || null }),
    ...(patch.circle === undefined ? {} : { circleId: circle?.id ?? null }),
    ...(patch.howMet === undefined ? {} : { howMet: trimmedOrNull(patch.howMet) }),
    ...(patch.metOn === undefined ? {} : { metOn: patch.metOn }),
    ...(patch.birthday === undefined ? {} : birthdayColumns(patch.birthday)),
    ...(patch.remind === undefined ? {} : { remind: patch.remind }),
    // Archiving again keeps the first time; bringing one back clears it.
    ...(patch.archived === undefined
      ? {}
      : { archivedAt: patch.archived ? (row.archivedAt ?? at) : null }),
    updatedAt: at,
  }
  await ctx.db.batch([
    ...(circle?.make == null ? [] : [circle.make]),
    ctx.db.update(people).set(set).where(eq(people.id, id)),
  ])
  const person = await loadPerson(ctx, id)
  if (person === undefined) throw personNotFound()
  ctx.log.info(
    { person: id, fields: Object.keys(set).length - 1, circleMade: circle?.make != null },
    'person changed',
  )
  changed(ctx)
  return person
}

/** Deletes a person with every note, detail and gift idea of theirs in one batch. */
export async function removePerson(
  ctx: PluginContext,
  id: string,
): Promise<{ removed: boolean; notes: number }> {
  const [goneNotes = [], goneDetails = [], goneIdeas = [], gonePeople = []] = await ctx.db.batch([
    ctx.db.delete(notes).where(eq(notes.personId, id)).returning({ id: notes.id }),
    ctx.db.delete(details).where(eq(details.personId, id)).returning({ id: details.id }),
    ctx.db.delete(giftIdeas).where(eq(giftIdeas.personId, id)).returning({ id: giftIdeas.id }),
    ctx.db.delete(people).where(eq(people.id, id)).returning({ id: people.id }),
  ])
  const removed = gonePeople.length > 0
  const count = goneNotes.length
  const rest = goneDetails.length + goneIdeas.length
  if (!removed && count === 0 && rest === 0) return { removed: false, notes: 0 }
  ctx.log.info(
    { person: id, notes: count, details: goneDetails.length, giftIdeas: goneIdeas.length },
    'person deleted',
  )
  changed(ctx)
  return { removed, notes: count }
}

// ---------------------------------------------------------------------------------------------
// Notes

/**
 * Saves a dated note about one person, on the owner's day. The insert selects from the person's
 * own row, so a person deleted meanwhile (people.remove's batch) leaves no note behind: no row
 * goes in, and the call answers not found.
 */
export async function addNote(
  ctx: PluginContext,
  personId: string,
  text: string,
  kind: NoteKind,
): Promise<Note> {
  const body = text.trim()
  if (body === '') throw new ActionError('blank_note', 'A note needs a few words.')
  const at = ctx.now().toISOString()
  const row: NoteRow = {
    id: randomUUIDv7(),
    personId,
    text: body,
    kind,
    day: ctx.dayOf(),
    createdAt: at,
    updatedAt: at,
  }
  const inserted = await ctx.db
    .insert(notes)
    .select(
      ctx.db
        .select({
          id: sql<string>`${row.id}`.as('id'),
          personId: people.id,
          text: sql<string>`${row.text}`.as('text'),
          kind: sql<string>`${row.kind}`.as('kind'),
          day: sql<string>`${row.day}`.as('day'),
          createdAt: sql<string>`${at}`.as('created_at'),
          updatedAt: sql<string>`${at}`.as('updated_at'),
        })
        .from(people)
        .where(eq(people.id, personId)),
    )
    .returning({ id: notes.id })
  if (inserted.length === 0) throw personNotFound()
  ctx.emit(noted, { personId, noteId: row.id, kind, at })
  ctx.log.info({ person: personId, note: row.id, kind }, 'note saved')
  changed(ctx)
  return toNote(row)
}

/** Deletes one note; false when there was none with that id. */
export async function deleteNote(ctx: PluginContext, noteId: string): Promise<boolean> {
  const gone = await ctx.db
    .delete(notes)
    .where(eq(notes.id, noteId))
    .returning({ id: notes.id, personId: notes.personId })
  const [note] = gone
  if (note === undefined) return false
  // Ideas worked out ahead from the notes may hold the deleted note's words: empty them from
  // today on, so the birthday text says "Ask Silas" instead, with no new AI call.
  await ctx.db
    .update(giftIdeas)
    .set({ ideas: '[]', updatedAt: ctx.now().toISOString() })
    .where(and(eq(giftIdeas.personId, note.personId), gte(giftIdeas.day, ctx.dayOf())))
  ctx.log.info({ person: note.personId, note: note.id }, 'note deleted')
  changed(ctx)
  return true
}

// ---------------------------------------------------------------------------------------------
// Circles

/**
 * Makes a circle, or renames one by id. Making one whose name a circle has already answers that
 * circle; renaming one to another circle's name is refused.
 */
export async function saveCircle(
  ctx: PluginContext,
  input: { id?: string | undefined; name: string },
): Promise<Circle> {
  const name = oneLine(input.name)
  if (name === '') throw new ActionError('blank_circle', 'A circle needs a name.')
  const key = circleKey(name)
  const list = await circleRows(ctx)
  const at = ctx.now().toISOString()
  if (input.id === undefined) {
    const found = list.find((c) => c.nameKey === key)
    if (found !== undefined) return toCircle(found, await circleCount(ctx, found.id))
    await makeCircle(ctx, name, key, at)
    // By its key: one made meanwhile under the same name is the one answered.
    const made = await findCircle(ctx, name)
    if (made === undefined) throw new Error('the circle made is not there')
    ctx.log.info({ circle: made.id }, 'circle made')
    changed(ctx)
    return toCircle(made, await circleCount(ctx, made.id))
  }
  const row = list.find((c) => c.id === input.id)
  if (row === undefined) throw circleNotFound()
  if (list.some((c) => c.id !== row.id && c.nameKey === key)) {
    throw new ActionError('circle_exists', `There is already a circle called "${name}".`, 409)
  }
  const [saved] = await ctx.db
    .update(circles)
    .set({ name, nameKey: key, updatedAt: at })
    .where(eq(circles.id, row.id))
    .returning()
  if (saved === undefined) throw circleNotFound()
  ctx.log.info({ circle: saved.id }, 'circle renamed')
  changed(ctx)
  return toCircle(saved, await circleCount(ctx, saved.id))
}

/** Deletes a circle; its people stay, in no circle, in the same batch. */
export async function deleteCircle(ctx: PluginContext, id: string): Promise<boolean> {
  const at = ctx.now().toISOString()
  const [moved = [], gone = []] = await ctx.db.batch([
    ctx.db
      .update(people)
      .set({ circleId: null, updatedAt: at })
      .where(eq(people.circleId, id))
      .returning({ id: people.id }),
    ctx.db.delete(circles).where(eq(circles.id, id)).returning({ id: circles.id }),
  ])
  if (gone.length === 0) return false
  ctx.log.info({ circle: id, people: moved.length }, 'circle deleted')
  changed(ctx)
  return true
}
