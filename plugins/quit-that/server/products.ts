// Quit That's products (#1356): what a habit is had as, each with its sizes and its dose per size
// unit in the habit's unit, given directly (500 ml at 160 mg is 0.32 mg per ml) or from a potency
// with mass units (a 0.1 g session at 78 % is 78 mg, units.ts). A new substance is data here,
// never code. The first five products at their default size are the habit's presets, and the
// first product's default dose is the size of "one more" (amount.ts).
// - Names and aliases are unique across every tracked habit and product, ignoring case.
// - An entry keeps the dose it was logged at; a product changed later rewrites it only when the
//   owner says the new figure corrects a mistake (`fixPast`).
// - A source's title and link, and effects text that came from one, never leave this file through
//   toProduct(): only the alerts and the screens show them (toCatalogProduct(), #1359).
// Logs carry habit and product ids and counts, never a name, effects, a potency or a dose.
import { ActionError, type PluginContext } from '@silas/sdk'
import { and, asc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import type { z } from 'zod'
import {
  MAX_ALIASES,
  MAX_PRESETS,
  MAX_PRODUCTS,
  MAX_SIZES,
  PRODUCT_USE_DAYS,
  updated,
  type CatalogProduct,
  type Product,
} from '../contract.ts'
import { tidy } from './amount.ts'
import { addDays } from './days.ts'
import type { HabitRow } from './habits.ts'
import { byName, normalize, tidyName } from './names.ts'
import { entries, habits, products, type PresetRow, type SizeRow } from './schema.ts'
import { keepDays, keepUnpriced } from './timeline.ts'
import { massFactor } from './units.ts'

export type ProductRow = typeof products.$inferSelect
type Write = BatchItem<'sqlite'>
/** What a dose needs from a product. */
type Dosed = Pick<ProductRow, 'concentration' | 'potencyPercent' | 'sizeUnit' | 'sizes'>

/** A size as an action gives it: a name and an own dose are optional. */
export interface SizeInput {
  size: number
  name?: string | null | undefined
  dose?: number | null | undefined
}

/** The owner's figures for a product: the default size's dose, or a potency. */
interface Figures {
  dose?: number | undefined
  potencyPercent?: number | undefined
}

/** Where a product's figure came from: the owner, or a source a lookup found (#1363). */
export type Provenance =
  | { basis: 'owner' }
  | { basis: 'sourced'; title: string | null; url: string | null; year: number | null }

const OWNER: Provenance = { basis: 'owner' }
/** The most a size's dose may be, as an amount may (contract.ts). */
const MAX_DOSE = 100_000

function changed(ctx: PluginContext, habitId: string): void {
  ctx.emit(updated, { at: ctx.now().toISOString(), habitId })
}

/** The dose in the habit's unit per one size unit: from the potency while both units are masses. */
export function concentrationOf(p: Dosed, unit: string | null): number {
  if (p.potencyPercent !== null) {
    const factor = massFactor(p.sizeUnit, unit)
    if (factor !== null) return (p.potencyPercent / 100) * factor
  }
  return p.concentration
}

/** The dose of `size` in the habit's unit: the size's own, else the dose per unit × the size. */
export function doseAt(p: Dosed, size: number, unit: string | null): number {
  const own = p.sizes.find((s) => s.size === size)?.dose ?? null
  return own ?? tidy(size * concentrationOf(p, unit))
}

/** The default size: the first. */
export const defaultSize = (p: Pick<ProductRow, 'sizes'>): SizeRow =>
  p.sizes[0] ?? { size: 1, name: null, dose: null }

/** The habit's presets since #1356: its first five products at their default size. */
export function presetsOf(list: readonly ProductRow[], unit: string | null): PresetRow[] {
  return list.slice(0, MAX_PRESETS).map((p) => ({
    name: p.name,
    amount: doseAt(p, defaultSize(p).size, unit),
  }))
}

/** The active products of these habits, in the owner's order. */
export async function productsOf(
  ctx: PluginContext,
  habitIds: readonly string[],
): Promise<ProductRow[]> {
  if (habitIds.length === 0) return []
  return await ctx.db
    .select()
    .from(products)
    .where(and(inArray(products.habitId, [...habitIds]), isNull(products.archivedAt)))
    .orderBy(asc(products.sort), asc(products.id))
}

/** Every product's name of a habit, archived ones too, by id: entries keep their product. */
export async function productNamesOf(
  ctx: PluginContext,
  habitId: string,
): Promise<Map<number, string>> {
  const rows = await ctx.db
    .select({ id: products.id, name: products.name })
    .from(products)
    .where(eq(products.habitId, habitId))
  return new Map(rows.map((r) => [r.id, r.name]))
}

/** The tracked habits' names, aliases and ids. */
async function trackedHabits(ctx: PluginContext) {
  return await ctx.db
    .select({ id: habits.id, name: habits.name, aliases: habits.aliases })
    .from(habits)
    .where(isNull(habits.archivedAt))
}

/** Every active product of a tracked habit. */
export async function trackedProducts(ctx: PluginContext): Promise<ProductRow[]> {
  return await productsOf(
    ctx,
    (await trackedHabits(ctx)).map((h) => h.id),
  )
}

/**
 * Refuses a name or alias in `keys` (normalized) that another tracked habit or active product
 * has: names are unique across both, ignoring case. `self` is what is being named.
 */
export async function checkTaken(
  ctx: PluginContext,
  keys: ReadonlySet<string>,
  self: { habitId: string } | { productId: number } | null,
  // The names the row already holds: only the ones a call adds are refused, so a name shared
  // since before products (presets were unique within one habit only) never blocks a save.
  held: readonly string[] = [],
): Promise<void> {
  const kept = new Set(held.map(normalize))
  const added = new Set([...keys].filter((k) => !kept.has(k)))
  if (added.size === 0) return
  const list = await trackedHabits(ctx)
  const clashIn = (names: readonly string[]) => names.find((n) => added.has(normalize(n)))
  for (const h of list) {
    if (self !== null && 'habitId' in self && self.habitId === h.id) continue
    const clash = clashIn([h.name, ...h.aliases])
    if (clash !== undefined) {
      throw new ActionError('name_taken', `"${clash}" already belongs to ${h.name}.`, 409)
    }
  }
  const habitName = new Map(list.map((h) => [h.id, h.name]))
  for (const p of await productsOf(ctx, [...habitName.keys()])) {
    if (self !== null && 'productId' in self && self.productId === p.id) continue
    const clash = clashIn([p.name, ...p.aliases])
    if (clash !== undefined) {
      const of = habitName.get(p.habitId) ?? 'a habit'
      throw new ActionError('name_taken', `"${clash}" already belongs to ${p.name} (${of}).`, 409)
    }
  }
}

/**
 * A product's name and aliases, cleaned, with their keys; another's are refused, unless the
 * product already holds it (`held`).
 */
async function productNames(
  ctx: PluginContext,
  name: string,
  aliases: readonly string[],
  self: number | null,
  held: readonly string[] = [],
): Promise<{ name: string; aliases: string[] }> {
  const clean = tidyName(name)
  if (normalize(clean) === '') throw new ActionError('bad_name', 'The name is empty.')
  const keys = new Set([normalize(clean)])
  const kept: string[] = []
  for (const alias of aliases) {
    const a = tidyName(alias)
    const key = normalize(a)
    if (key === '' || keys.has(key)) continue
    keys.add(key)
    kept.push(a)
  }
  if (kept.length > MAX_ALIASES) {
    throw new ActionError('too_many_aliases', `At most ${String(MAX_ALIASES)} aliases.`)
  }
  await checkTaken(ctx, keys, self === null ? null : { productId: self }, held)
  return { name: clean, aliases: kept }
}

/** Sizes with tidy names, none alike in size or name, at most MAX_SIZES. */
function cleanSizes(sizes: readonly SizeInput[]): SizeRow[] {
  if (sizes.length === 0) throw new ActionError('bad_sizes', 'A product needs a size.')
  if (sizes.length > MAX_SIZES) {
    throw new ActionError('bad_sizes', `At most ${String(MAX_SIZES)} sizes.`)
  }
  const seen = new Set<string>()
  return sizes.map((s) => {
    const name = s.name == null || normalize(s.name) === '' ? null : tidyName(s.name)
    for (const key of [`#${String(s.size)}`, ...(name === null ? [] : [normalize(name)])]) {
      if (seen.has(key)) throw new ActionError('bad_sizes', 'Two sizes cannot be alike.')
      seen.add(key)
    }
    return { size: s.size, name, dose: s.dose ?? null }
  })
}

/** Every size's dose is above 0 and at most MAX_DOSE, as an amount logged must be. */
function checkDoses(p: Dosed, unit: string | null): void {
  for (const s of p.sizes) {
    const dose = doseAt(p, s.size, unit)
    if (!(dose > 0 && dose <= MAX_DOSE)) {
      throw new ActionError(
        'bad_dose',
        `A size's dose must be above 0 and at most ${String(MAX_DOSE)}.`,
      )
    }
  }
}

/**
 * The dose per unit and potency the owner's figures give: a dose for the default size (or the
 * default size's own dose), or a potency, which needs the size unit and the habit's unit in mass.
 */
function figuresOf(
  unit: string | null,
  sizeUnit: string,
  sizes: readonly SizeRow[],
  f: Figures,
): { concentration: number; potencyPercent: number | null; sizes: SizeRow[] } {
  const [first, ...rest] = sizes
  if (first === undefined) throw new ActionError('bad_sizes', 'A product needs a size.')
  if (f.dose !== undefined && f.potencyPercent !== undefined) {
    throw new ActionError('bad_figures', 'Give a dose or a potency, not both.')
  }
  if (f.potencyPercent !== undefined) {
    const factor = massFactor(sizeUnit, unit)
    if (factor === null) {
      throw new ActionError(
        'potency_needs_mass',
        "A potency needs sizes in a mass unit (mcg, mg, g or kg) and the habit's unit in one too.",
      )
    }
    return {
      concentration: (f.potencyPercent / 100) * factor,
      potencyPercent: f.potencyPercent,
      sizes: [...sizes],
    }
  }
  const dose = f.dose ?? first.dose
  if (dose === null) {
    throw new ActionError('no_dose', 'Give the dose of its default size, or its potency.')
  }
  // The default size's dose is then the product's: it is no override of its own.
  return {
    concentration: dose / first.size,
    potencyPercent: null,
    sizes: [{ ...first, dose: null }, ...rest],
  }
}

/** A size unit as it is kept: tidy, and never empty. */
function cleanSizeUnit(unit: string): string {
  const u = tidyName(unit)
  if (u === '') throw new ActionError('bad_unit', 'The size unit is empty.')
  return u
}

/** Effects text as it is kept: trimmed; empty is none. */
const cleanEffects = (text: string | null | undefined): string | null => {
  const t = text?.trim() ?? ''
  return t === '' ? null : t
}

/** The source fields a provenance sets. */
const sourceOf = (from: Provenance) =>
  from.basis === 'sourced'
    ? { sourceTitle: from.title, sourceUrl: from.url, sourceYear: from.year }
    : { sourceTitle: null, sourceUrl: null, sourceYear: null }

/**
 * Adds a product to a habit. The owner's figures are basis `owner`; a lookup's (#1363) pass its
 * source, and its effects text is then marked as sourced too.
 */
export async function addProductTo(
  ctx: PluginContext,
  habit: Pick<HabitRow, 'id' | 'amountUnit'>,
  input: Figures & {
    name: string
    aliases?: readonly string[] | undefined
    sizeUnit: string
    sizes?: readonly SizeInput[] | undefined
    effects?: string | null | undefined
  },
  from: Provenance = OWNER,
): Promise<ProductRow> {
  const list = await productsOf(ctx, [habit.id])
  if (list.length >= MAX_PRODUCTS) {
    throw new ActionError(
      'too_many_products',
      `At most ${String(MAX_PRODUCTS)} products a habit.`,
      409,
    )
  }
  const names = await productNames(ctx, input.name, input.aliases ?? [], null)
  const sizeUnit = cleanSizeUnit(input.sizeUnit)
  const figures = figuresOf(
    habit.amountUnit,
    sizeUnit,
    cleanSizes(input.sizes ?? [{ size: 1 }]),
    input,
  )
  checkDoses({ sizeUnit, ...figures }, habit.amountUnit)
  const effects = cleanEffects(input.effects)
  const now = ctx.now().toISOString()
  const [row] = await ctx.db
    .insert(products)
    .values({
      habitId: habit.id,
      ...names,
      sizeUnit,
      ...figures,
      effects,
      effectsBy: effects === null ? null : from.basis,
      basis: from.basis,
      ...sourceOf(from),
      sort: Math.max(0, ...list.map((p) => p.sort + 1)),
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
    })
    .returning()
  if (row === undefined) throw new Error('the insert returned no row')
  ctx.log.info(
    { habit: habit.id, product: row.id, sizes: row.sizes.length, basis: from.basis },
    'product added',
  )
  // A new product goes last, so only a habit's first becomes its default dose (#105).
  if (list.length === 0) await keepUnpriced(ctx, habit.id)
  changed(ctx, habit.id)
  return row
}

/**
 * Changes a product. A new dose or potency is the owner's (basis `owner`); a source stays, shown
 * for reference only (#1359). With `fixPast` the product's entries logged at a size are
 * refigured with it in the same batch, else every entry keeps the dose it was logged at.
 */
export async function changeProduct(
  ctx: PluginContext,
  row: ProductRow,
  habit: Pick<HabitRow, 'id' | 'amountUnit'>,
  input: Figures & {
    name?: string | undefined
    aliases?: readonly string[] | undefined
    sizes?: readonly SizeInput[] | undefined
    effects?: string | null | undefined
    sort?: number | undefined
    fixPast?: boolean | undefined
  },
): Promise<ProductRow> {
  const unit = habit.amountUnit
  const next: ProductRow = { ...row, updatedAt: ctx.now().toISOString() }
  if (input.name !== undefined || input.aliases !== undefined) {
    Object.assign(
      next,
      await productNames(ctx, input.name ?? row.name, input.aliases ?? row.aliases, row.id, [
        row.name,
        ...row.aliases,
      ]),
    )
  }
  if (input.sizes !== undefined) next.sizes = cleanSizes(input.sizes)
  const refigured = input.dose !== undefined || input.potencyPercent !== undefined
  if (refigured) {
    Object.assign(next, figuresOf(unit, row.sizeUnit, next.sizes, input), { basis: 'owner' })
  }
  checkDoses(next, unit)
  if (input.effects !== undefined) {
    next.effects = cleanEffects(input.effects)
    next.effectsBy = next.effects === null ? null : 'owner'
  }
  // The default product's default dose prices each use logged without an amount (amount.ts): a
  // new place, or the default product's new figures or sizes, may move it on the timeline (#105).
  const movesDefault =
    input.sort !== undefined ||
    ((refigured || input.sizes !== undefined) &&
      (await productsOf(ctx, [habit.id]))[0]?.id === row.id)

  const writes: Write[] = []
  if (input.sort !== undefined) {
    // Its new place in the owner's order, the others renumbered round it.
    const order = (await productsOf(ctx, [habit.id])).filter((p) => p.id !== row.id)
    order.splice(Math.min(input.sort, order.length), 0, next)
    order.forEach((p, i) => {
      if (p.id === row.id) next.sort = i
      else if (p.sort !== i) {
        writes.push(ctx.db.update(products).set({ sort: i }).where(eq(products.id, p.id)))
      }
    })
  }
  let fixed = 0
  /** The days whose doses a correction changes, for the shared timeline (#105). */
  const fixedDays: string[] = []
  if (input.fixPast === true) {
    // A correction: each entry logged at a size takes the new figure for that size.
    const logged = await ctx.db
      .select({ size: entries.size, day: entries.day })
      .from(entries)
      .where(and(eq(entries.productId, row.id), isNotNull(entries.size)))
    fixed = logged.length
    fixedDays.push(...logged.map((e) => e.day))
    for (const size of new Set(logged.flatMap((e) => (e.size === null ? [] : [e.size])))) {
      writes.push(
        ctx.db
          .update(entries)
          .set({ amount: doseAt(next, size, unit) })
          .where(and(eq(entries.productId, row.id), eq(entries.size, size))),
      )
    }
  }
  const { id, ...set } = next
  await ctx.db.batch([ctx.db.update(products).set(set).where(eq(products.id, id)), ...writes])
  ctx.log.info(
    {
      habit: habit.id,
      product: id,
      renamed: next.name !== row.name,
      sizes: next.sizes.length,
      refigured,
      sort: input.sort !== undefined,
      fixed,
    },
    'product changed',
  )
  if (movesDefault) await keepUnpriced(ctx, habit.id, fixedDays)
  else await keepDays(ctx, fixedDays)
  changed(ctx, habit.id)
  return next
}

/** Stops offering a product; the entries logged with it keep their dose and name. */
export async function archiveProductRow(ctx: PluginContext, row: ProductRow): Promise<void> {
  const now = ctx.now().toISOString()
  await ctx.db
    .update(products)
    .set({ archivedAt: now, updatedAt: now })
    .where(eq(products.id, row.id))
  ctx.log.info({ habit: row.habitId, product: row.id }, 'product archived')
  // It may have been the default, whose dose prices a use logged without an amount (#105).
  await keepUnpriced(ctx, row.habitId)
  changed(ctx, row.habitId)
}

/** A habit's products for its settings (#1359): the active ones in order, then the archived. */
export async function catalogOf(ctx: PluginContext, habitId: string): Promise<ProductRow[]> {
  const rows = await ctx.db
    .select()
    .from(products)
    .where(eq(products.habitId, habitId))
    .orderBy(asc(products.sort), asc(products.id))
  return [
    ...rows.filter((p) => p.archivedAt === null),
    ...rows.filter((p) => p.archivedAt !== null),
  ]
}

/** The archived product of a tracked habit `ref` names: its id, or its name or alias. */
export async function resolveArchived(ctx: PluginContext, ref: string): Promise<ProductRow> {
  const ids = (await trackedHabits(ctx)).map((h) => h.id)
  const list =
    ids.length === 0
      ? []
      : await ctx.db
          .select()
          .from(products)
          .where(and(inArray(products.habitId, ids), isNotNull(products.archivedAt)))
          .orderBy(asc(products.sort), asc(products.id))
  const id = ref.trim()
  const found =
    (/^\d{1,12}$/.test(id) ? list.find((p) => p.id === Number(id)) : undefined) ?? byName(list, ref)
  if (found === undefined) {
    throw new ActionError('unknown_product', `No archived product called "${id}".`, 404)
  }
  return found
}

/**
 * Offers an archived product again, in its old place in the order. Refused when the habit has
 * MAX_PRODUCTS active, or when another habit or product took its name since: rename that first.
 */
export async function restoreProductRow(ctx: PluginContext, row: ProductRow): Promise<ProductRow> {
  if ((await productsOf(ctx, [row.habitId])).length >= MAX_PRODUCTS) {
    throw new ActionError(
      'too_many_products',
      `At most ${String(MAX_PRODUCTS)} products a habit: archive one first.`,
      409,
    )
  }
  const keys = new Set([row.name, ...row.aliases].map(normalize))
  await checkTaken(ctx, keys, { productId: row.id })
  const now = ctx.now().toISOString()
  await ctx.db
    .update(products)
    .set({ archivedAt: null, updatedAt: now })
    .where(eq(products.id, row.id))
  ctx.log.info({ habit: row.habitId, product: row.id }, 'product restored')
  // Back in its old place, it may be the default again (#105).
  await keepUnpriced(ctx, row.habitId)
  changed(ctx, row.habitId)
  return { ...row, archivedAt: null, updatedAt: now }
}

/**
 * A product as a habit's settings show it (#1359): toProduct()'s figures, the effects whoever
 * wrote them, the source, its place and when it was archived. Only for actions that are no
 * Claude tool.
 */
export function toCatalogProduct(
  p: ProductRow,
  unit: string | null,
  stats?: { uses30: number; lastAt: string | null },
): z.input<typeof CatalogProduct> {
  return {
    ...toProduct(p, unit, stats),
    effects: p.effects,
    effectsBy: p.effectsBy,
    source:
      p.sourceUrl === null ? null : { title: p.sourceTitle, year: p.sourceYear, url: p.sourceUrl },
    sort: p.sort,
    archivedAt: p.archivedAt,
  }
}

/**
 * The writes that make presets a habit's products (#1356), for `presets?` on addHabit and
 * updateHabit, so the old preset editor keeps working: a new name adds a product of one piece a
 * size, a known one takes the new dose for its default size (only when it differs, so a potency
 * stays when nothing changed), and none is archived. `taken` is the habit's own names.
 */
export async function presetWrites(
  ctx: PluginContext,
  habit: Pick<HabitRow, 'id' | 'amountUnit'> & { names: readonly string[] },
  presets: readonly PresetRow[],
): Promise<Write[]> {
  const list = await productsOf(ctx, [habit.id])
  const now = ctx.now().toISOString()
  const writes: Write[] = []
  const added: PresetRow[] = []
  for (const preset of presets) {
    const known = list.find((p) => normalize(p.name) === normalize(preset.name))
    if (known === undefined) {
      added.push(preset)
      continue
    }
    const size = defaultSize(known)
    if (doseAt(known, size.size, habit.amountUnit) === tidy(preset.amount)) continue
    writes.push(
      ctx.db
        .update(products)
        .set({
          concentration: preset.amount / size.size,
          potencyPercent: null,
          sizes: [{ ...size, dose: null }, ...known.sizes.slice(1)],
          basis: 'owner',
          updatedAt: now,
        })
        .where(eq(products.id, known.id)),
    )
  }
  if (added.length === 0) return writes
  if (list.length + added.length > MAX_PRODUCTS) {
    throw new ActionError(
      'too_many_products',
      `At most ${String(MAX_PRODUCTS)} products a habit.`,
      409,
    )
  }
  const keys = new Set(added.map((p) => normalize(p.name)))
  const own = habit.names.find((n) => keys.has(normalize(n)))
  if (own !== undefined) {
    throw new ActionError('name_taken', `"${own}" already names the habit.`, 409)
  }
  await checkTaken(ctx, keys, { habitId: habit.id })
  const sort = Math.max(0, ...list.map((p) => p.sort + 1))
  writes.push(
    ctx.db.insert(products).values(
      added.map((p, i) => ({
        habitId: habit.id,
        name: p.name,
        aliases: [],
        sizeUnit: 'piece',
        concentration: p.amount,
        potencyPercent: null,
        sizes: [{ size: 1, name: null, dose: null }],
        effects: null,
        effectsBy: null,
        basis: 'owner' as const,
        ...sourceOf(OWNER),
        sort: sort + i,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
      })),
    ),
  )
  return writes
}

/** The product `ref` names (its id, name or alias, by find()'s rules), of one habit or any. */
export async function findProduct(
  ctx: PluginContext,
  ref: string,
  habitId?: string,
): Promise<ProductRow | undefined> {
  const list = habitId === undefined ? await trackedProducts(ctx) : await productsOf(ctx, [habitId])
  const id = ref.trim()
  if (/^\d{1,12}$/.test(id)) {
    const byId = list.find((p) => p.id === Number(id))
    if (byId !== undefined) return byId
  }
  return byName(list, ref)
}

export async function resolveProduct(ctx: PluginContext, ref: string): Promise<ProductRow> {
  const found = await findProduct(ctx, ref)
  if (found !== undefined) return found
  const list = await trackedProducts(ctx)
  const key = normalize(ref)
  const alike = list.filter((p) => [p.name, ...p.aliases].some((n) => normalize(n) === key))
  if (alike.length > 1) {
    throw new ActionError(
      'ambiguous_product',
      `More than one product is called "${ref.trim()}": name it by its id (${alike.map((p) => String(p.id)).join(', ')}).`,
      409,
    )
  }
  throw new ActionError(
    'unknown_product',
    list.length === 0
      ? 'There are no products yet.'
      : `No product called "${ref.trim()}". Yours: ${list.map((p) => p.name).join(', ')}.`,
    404,
  )
}

/** Each product's uses over the last PRODUCT_USE_DAYS days (today included), and its last use. */
export async function useStats(
  ctx: PluginContext,
  habitId: string,
  today: string,
): Promise<Map<number, { uses30: number; lastAt: string | null }>> {
  const from = addDays(today, -(PRODUCT_USE_DAYS - 1))
  const rows = await ctx.db
    .select({
      productId: entries.productId,
      uses30: sql<number>`sum(case when ${entries.day} >= ${from} then 1 else 0 end)`,
      lastAt: sql<string | null>`max(${entries.at})`,
    })
    .from(entries)
    .where(and(eq(entries.habitId, habitId), eq(entries.kind, 'had'), isNotNull(entries.productId)))
    .groupBy(entries.productId)
  return new Map(
    rows.flatMap((r) =>
      r.productId === null ? [] : [[r.productId, { uses30: r.uses30, lastAt: r.lastAt }]],
    ),
  )
}

/**
 * A product as the actions give it: each size with its dose in the habit's unit, and the effects
 * only when the owner wrote them. Never a source's title or link.
 */
export function toProduct(
  p: ProductRow,
  unit: string | null,
  stats?: { uses30: number; lastAt: string | null },
): z.input<typeof Product> {
  return {
    id: p.id,
    habitId: p.habitId,
    name: p.name,
    aliases: p.aliases,
    sizeUnit: p.sizeUnit,
    concentration: concentrationOf(p, unit),
    potencyPercent: p.potencyPercent,
    sizes: p.sizes.map((s) => ({
      size: s.size,
      name: s.name,
      dose: doseAt(p, s.size, unit),
      ownDose: s.dose !== null,
    })),
    basis: p.basis,
    effects: p.effectsBy === 'owner' ? p.effects : null,
    uses30: stats?.uses30 ?? 0,
    lastAt: stats?.lastAt ?? null,
  }
}
