// people.import: the people the owner ticked from a contacts file read in the body (#1008). Only
// names, nicknames and birthdays reach core; the file itself never does. The plan is vcard.ts's
// `planImport`, the one the body's preview labels its rows with: a name that is exactly one person's
// only fills what that person lacks, never overwriting; other names are added with source
// `import`. Every write lands in one batch; logs hold counts only.
import { implement, type PluginContext } from '@silas/sdk'
import { and, eq, isNull } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import { randomUUIDv7 } from 'node:crypto'
import { added, importPeople, type ImportPerson } from '../contract.ts'
import { planImport, type KnownPerson } from '../vcard.ts'
import { people } from './schema.ts'
import { changed } from './store.ts'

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
  let filled = 0
  for (const s of steps) {
    if (s.kind !== 'fill') continue
    filled++
    // Each only where the field is still empty, so nothing set meanwhile is overwritten.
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
  const counts = { added: fresh.length, filled, skipped: steps.length - fresh.length - filled }
  ctx.log.info({ rows: rows.length, ...counts }, 'people imported')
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
