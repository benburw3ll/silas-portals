// people.import: the people the owner ticked from a contacts file read in the body (#1008). Only
// names, nicknames, birthdays and, when the owner left "Bring their details" on, contact details
// (#1129) reach core; the file itself never does. The plan is vcard.ts's `planImport`, the one the
// body's preview labels its rows with: a name that is exactly one person's only fills what that
// person lacks, never overwriting; other names are added with source `import`. A detail goes in
// only when its person has none of the same kind and value (detail-values.ts `detailKey`); none is
// ever changed or removed. Every write lands in one batch; logs hold counts only.
import { implement, type PluginContext } from '@silas/sdk'
import { and, eq, isNull, notInArray } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import { randomUUIDv7 } from 'node:crypto'
import {
  added,
  importPeople,
  MAX_DETAILS,
  type ImportDetail,
  type ImportPerson,
} from '../contract.ts'
import { detailKey } from '../detail-values.ts'
import { planImport, type KnownPerson } from '../vcard.ts'
import { details, people } from './schema.ts'
import { changed, type DetailRow } from './store.ts'

/** Rows per insert statement: well under SQLite's limit on bound values (14 columns a row). */
const INSERT_CHUNK = 200

async function knownPeople(ctx: PluginContext): Promise<KnownPerson[]> {
  const rows = await ctx.db
    .select({
      id: people.id,
      name: people.name,
      nickname: people.nickname,
      month: people.birthdayMonth,
      day: people.birthdayDay,
      year: people.birthYear,
    })
    .from(people)
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    nickname: r.nickname,
    birthday:
      r.month === null || r.day === null ? null : { month: r.month, day: r.day, year: r.year },
  }))
}

/** What a person has of details: which, how many, and the next place in each kind. */
interface Held {
  keys: Set<string>
  count: number
  next: Map<string, number>
}

const nothingHeld = (): Held => ({ keys: new Set(), count: 0, next: new Map() })

/** The details the people already here have, by person. */
async function heldDetails(ctx: PluginContext): Promise<Map<string, Held>> {
  const rows = await ctx.db
    .select({
      personId: details.personId,
      kind: details.kind,
      value: details.value,
      sort: details.sort,
    })
    .from(details)
  const byPerson = new Map<string, Held>()
  for (const r of rows) {
    const held = byPerson.get(r.personId) ?? nothingHeld()
    held.keys.add(detailKey(r.kind, r.value))
    held.count++
    held.next.set(r.kind, Math.max(held.next.get(r.kind) ?? 0, r.sort + 1))
    byPerson.set(r.personId, held)
  }
  return byPerson
}

/** The rows for the details a person has none of yet, after their others, up to MAX_DETAILS. */
function newDetails(
  personId: string,
  held: Held,
  incoming: readonly ImportDetail[],
  at: string,
): DetailRow[] {
  const rows: DetailRow[] = []
  for (const d of incoming) {
    if (held.count >= MAX_DETAILS) break
    const key = detailKey(d.kind, d.value)
    if (held.keys.has(key)) continue
    held.keys.add(key)
    held.count++
    const sort = held.next.get(d.kind) ?? 0
    held.next.set(d.kind, sort + 1)
    rows.push({
      id: randomUUIDv7(),
      personId,
      kind: d.kind,
      label: d.label ?? null,
      value: d.value,
      sort,
      createdAt: at,
      updatedAt: at,
    })
  }
  return rows
}

/** Adds and fills the people `rows` name, archived people counted as here. */
export async function importContacts(
  ctx: PluginContext,
  rows: readonly ImportPerson[],
): Promise<{ added: number; filled: number; skipped: number }> {
  const steps = planImport(await knownPeople(ctx), rows)
  const at = ctx.now().toISOString()
  const fresh = steps.flatMap((s) => (s.kind === 'add' ? [{ ...s, id: randomUUIDv7() }] : []))
  const writes: BatchItem<'sqlite'>[] = []
  for (let i = 0; i < fresh.length; i += INSERT_CHUNK) {
    const values = fresh.slice(i, i + INSERT_CHUNK).map((p) => ({
      id: p.id,
      name: p.name,
      nickname: p.nickname,
      circleId: null,
      howMet: null,
      metOn: null,
      birthdayMonth: p.birthday?.month ?? null,
      birthdayDay: p.birthday?.day ?? null,
      birthYear: p.birthday?.year ?? null,
      remind: true,
      source: 'import',
      archivedAt: null,
      createdAt: at,
      updatedAt: at,
    }))
    writes.push(ctx.db.insert(people).values(values))
  }
  const detailRows = fresh.flatMap((p) => newDetails(p.id, nothingHeld(), p.details, at))

  // The people already here: a field only where it is still empty, a detail only where none is
  // the same, so nothing set meanwhile is overwritten.
  const here = steps.filter((s) => s.kind !== 'add' && s.personId !== null && s.details.length > 0)
  const held = here.length === 0 ? new Map<string, Held>() : await heldDetails(ctx)
  let filled = 0
  let hereDetails = 0
  for (const s of steps) {
    if (s.kind === 'add' || s.personId === null) continue
    const has = held.get(s.personId) ?? nothingHeld()
    held.set(s.personId, has)
    const got = newDetails(s.personId, has, s.details, at)
    detailRows.push(...got)
    hereDetails += got.length
    if (s.kind === 'skip') {
      if (got.length > 0) filled++
      continue
    }
    filled++
    if (s.nickname !== null) {
      writes.push(
        ctx.db
          .update(people)
          .set({ nickname: s.nickname, updatedAt: at })
          .where(and(eq(people.id, s.personId), isNull(people.nickname))),
      )
    }
    if (s.birthday !== null) {
      writes.push(
        ctx.db
          .update(people)
          .set({
            birthdayMonth: s.birthday.month,
            birthdayDay: s.birthday.day,
            birthYear: s.birthday.year,
            updatedAt: at,
          })
          .where(and(eq(people.id, s.personId), isNull(people.birthdayMonth))),
      )
    }
  }
  for (let i = 0; i < detailRows.length; i += INSERT_CHUNK) {
    writes.push(ctx.db.insert(details).values(detailRows.slice(i, i + INSERT_CHUNK)))
  }
  // A person here deleted since the plan was made keeps no detail: their delete took the rest.
  if (hereDetails > 0) {
    writes.push(
      ctx.db
        .delete(details)
        .where(notInArray(details.personId, ctx.db.select({ id: people.id }).from(people))),
    )
  }

  const counts = { added: fresh.length, filled, skipped: steps.length - fresh.length - filled }
  ctx.log.info({ rows: rows.length, ...counts, details: detailRows.length }, 'people imported')
  if (writes.length === 0) return counts
  await ctx.db.batch(writes)
  for (const p of fresh) {
    ctx.emit(added, { personId: p.id, hasBirthday: p.birthday !== null, source: 'import', at })
  }
  changed(ctx)
  return counts
}

export const importAction = implement(
  importPeople,
  async ({ people: rows }, ctx) => await importContacts(ctx, rows),
)
