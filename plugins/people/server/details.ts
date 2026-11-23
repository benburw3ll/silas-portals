// A person's contact details (#1126): people.setDetail and people.removeDetail. Details are the
// owner's personal data: never in an event payload, a log, a daily line or a nudge. Logs hold ids,
// kinds and counts only; every change sends people.updated, which carries a time and nothing else.
// The reads (people.get's details, by kind and then their order) are store.ts's.
import { ActionError, implement, type PluginContext } from '@silas/sdk'
import { and, eq, sql } from 'drizzle-orm'
import { randomUUIDv7 } from 'node:crypto'
import { MAX_DETAILS, removeDetail, setDetail, type Detail, type DetailKind } from '../contract.ts'
import { detailProblem, keptLabel, keptValue } from '../detail-values.ts'
import { details, people } from './schema.ts'
import { changed, detailCount, detailRow, personNotFound, personRow, toDetail } from './store.ts'

export interface DetailInput {
  personId: string
  id?: string | undefined
  kind: DetailKind
  label?: string | null | undefined
  value: string
}

const detailNotFound = () =>
  new ActionError(
    'not_found',
    'That person has no detail with that id. Read their details with people_get first.',
    404,
  )
const tooMany = () =>
  new ActionError(
    'too_many_details',
    `A person keeps at most ${String(MAX_DETAILS)} details. Delete one with people_removeDetail first.`,
    409,
  )

/** The next place in a person's details of one kind: after the others. */
const nextSort = (personId: string, kind: DetailKind) =>
  sql<number>`(SELECT coalesce(max(${details.sort}), -1) + 1 FROM ${details} WHERE ${details.personId} = ${personId} AND ${details.kind} = ${kind})`

/**
 * Adds a detail after the person's others of its kind. The insert selects from the person's own
 * row while they have room, so a person deleted meanwhile is left no detail and a full one gets
 * no 51st.
 */
async function addDetail(
  ctx: PluginContext,
  input: DetailInput,
  value: string,
  at: string,
): Promise<Detail> {
  const { personId, kind } = input
  if ((await personRow(ctx, personId)) === undefined) throw personNotFound()
  if ((await detailCount(ctx, personId)) >= MAX_DETAILS) throw tooMany()
  const id = randomUUIDv7()
  const label = keptLabel(input.label)
  const [row] = await ctx.db
    .insert(details)
    .select(
      ctx.db
        .select({
          id: sql<string>`${id}`.as('id'),
          personId: people.id,
          kind: sql<string>`${kind}`.as('kind'),
          label: (label === null ? sql<string | null>`NULL` : sql<string | null>`${label}`).as(
            'label',
          ),
          value: sql<string>`${value}`.as('value'),
          sort: nextSort(personId, kind).as('sort'),
          createdAt: sql<string>`${at}`.as('created_at'),
          updatedAt: sql<string>`${at}`.as('updated_at'),
        })
        .from(people)
        .where(
          and(
            eq(people.id, personId),
            sql`(SELECT count(*) FROM ${details} WHERE ${details.personId} = ${personId}) < ${MAX_DETAILS}`,
          ),
        ),
    )
    .returning()
  if (row === undefined) {
    throw (await personRow(ctx, personId)) === undefined ? personNotFound() : tooMany()
  }
  ctx.log.info({ person: personId, detail: id, kind }, 'detail added')
  changed(ctx)
  return toDetail(row)
}

/**
 * Changes one of the person's details by id: its kind, value and label (a label left out stays,
 * null clears it). A detail moved to another kind goes after that kind's others.
 */
async function changeDetail(
  ctx: PluginContext,
  input: DetailInput & { id: string },
  value: string,
  at: string,
): Promise<Detail> {
  const { personId, id, kind } = input
  const row = await detailRow(ctx, id)
  if (row?.personId !== personId) throw detailNotFound()
  const label = input.label === undefined ? row.label : keptLabel(input.label)
  const [saved] = await ctx.db
    .update(details)
    .set({
      kind,
      label,
      value,
      ...(row.kind === kind ? {} : { sort: nextSort(personId, kind) }),
      updatedAt: at,
    })
    .where(and(eq(details.id, id), eq(details.personId, personId)))
    .returning()
  if (saved === undefined) throw detailNotFound()
  ctx.log.info({ person: personId, detail: id, kind, moved: row.kind !== kind }, 'detail changed')
  changed(ctx)
  return toDetail(saved)
}

/**
 * Adds a detail, or changes one of the person's by id. An email needs an @, a date is a real
 * YYYY-MM-DD or --MM-DD, and a person keeps at most MAX_DETAILS: a refusal says why.
 */
export async function saveDetail(ctx: PluginContext, input: DetailInput): Promise<Detail> {
  const value = keptValue(input.kind, input.value)
  const problem = detailProblem(input.kind, value)
  if (problem !== null) throw new ActionError('bad_detail', problem)
  const at = ctx.now().toISOString()
  const { id } = input
  return id === undefined
    ? await addDetail(ctx, input, value, at)
    : await changeDetail(ctx, { ...input, id }, value, at)
}

/** Deletes one detail; false when there was none with that id. */
export async function deleteDetail(ctx: PluginContext, id: string): Promise<boolean> {
  const [gone] = await ctx.db
    .delete(details)
    .where(eq(details.id, id))
    .returning({ id: details.id, personId: details.personId })
  if (gone === undefined) return false
  ctx.log.info({ person: gone.personId, detail: gone.id }, 'detail deleted')
  changed(ctx)
  return true
}

/** A detail's kind in a sentence: "other" is a plain "detail". */
const KIND_WORDS: Record<DetailKind, string> = {
  address: 'address',
  phone: 'phone',
  email: 'email',
  date: 'date',
  link: 'link',
  other: 'detail',
}

/**
 * The line beside a call that waits for the owner's OK (#992): the person's name and the
 * detail's label and kind ("Person A: Home address"), never its value. Null when they are gone.
 */
async function describeDetail(
  ctx: PluginContext,
  personId: string,
  kind: DetailKind,
  label: string | null,
): Promise<string | null> {
  const name = (await personRow(ctx, personId))?.name ?? null
  if (name === null) return null
  return `${name}: ${label === null ? '' : `${label} `}${KIND_WORDS[kind]}`
}

export const setDetailAction = implement(
  setDetail,
  async (input, ctx) => await saveDetail(ctx, input),
  {
    describe: async ({ personId, id, kind, label }, ctx) => {
      const kept =
        label !== undefined || id === undefined
          ? keptLabel(label)
          : ((await detailRow(ctx, id))?.label ?? null)
      return await describeDetail(ctx, personId, kind, kept)
    },
  },
)

export const removeDetailAction = implement(
  removeDetail,
  async ({ id }, ctx) => ({ removed: await deleteDetail(ctx, id) }),
  {
    describe: async ({ id }, ctx) => {
      const row = await detailRow(ctx, id)
      if (row === undefined) return null
      const kind = toDetail(row).kind
      return await describeDetail(ctx, row.personId, kind, row.label)
    },
  },
)
