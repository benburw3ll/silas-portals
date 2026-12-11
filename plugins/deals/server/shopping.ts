// The owner's shopping profile (#1161): the stores they shop at and have ordered from, with their
// delivery rules, memberships, whether pickup is fine, an area for local stores, cashback portals,
// store cards, sales they name and standing wishes for hunts. Only what the owner gives is kept:
// no store is in it until they name it. Logs keep counts, never a store, a wish or the area.
import { randomUUIDv7 } from 'node:crypto'
import { ActionError, type PluginContext } from '@silas/sdk'
import { asc, desc, eq } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import { z } from 'zod'
import {
  MAX_SHOP_LIST,
  MAX_WISHES,
  SaleWeek,
  type shopping as shoppingAction,
  type Money,
  type ShopStore,
  type Shopping,
} from '../contract.ts'
import { storeKey } from './links.ts'
import { formatMoney, toMinor } from './money.ts'
import { shopping as profile, stores } from './schema.ts'
import { lastCurrency } from './store.ts'
import type { ShoppingFacts } from './types.ts'

export type ShoppingInput = z.infer<typeof shoppingAction.input>
type StoreRow = typeof stores.$inferSelect
type ProfileRow = typeof profile.$inferSelect
type ListName = 'memberships' | 'wishes' | 'cashback' | 'cards'

/** The profile's one row. */
const PROFILE_ID = 'profile'

/**
 * Big stores' usual free-delivery minimums, by store key and currency, in minor units: filled in
 * when the owner adds that store and their last currency is one of these, shown in the body's card
 * for them to correct. Data in code that goes stale (ADR-0089); a store not here gets none, and
 * neither does a home that has no currency yet.
 */
const USUAL_FREE_DELIVERY: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  amazon: { USD: 3500 },
  walmart: { USD: 3500 },
  chewy: { USD: 4900 },
}

const Names = z.array(z.string()).catch([])
const Sales = z.array(SaleWeek).catch([])

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase()
const money = (minor: number | null, currency: string | null): Money | null =>
  minor === null || currency === null ? null : { minor, currency }

function toStore(row: StoreRow): ShopStore {
  return {
    name: row.name,
    shops: row.shops,
    // As the owner said it, null until then: a first-order discount comes off only on false.
    ordered: row.ordered,
    freeDeliveryMin: money(row.freeDeliveryMinMinor, row.currency),
    delivery: money(row.deliveryMinor, row.currency),
    pickup: row.pickup,
    right: row.rightCount,
    wrong: row.wrongCount,
    beaten: row.beatenCount,
  }
}

const EMPTY: Omit<ProfileRow, 'createdAt' | 'updatedAt'> = {
  id: PROFILE_ID,
  pickup: null,
  area: null,
  memberships: [],
  wishes: [],
  cashback: [],
  cards: [],
  saleWeeks: [],
}

/** The profile row and the stores, the ones the owner shops at first, in the order they named them. */
async function load(ctx: PluginContext): Promise<{ row: ProfileRow | null; list: StoreRow[] }> {
  const [[row], list] = await Promise.all([
    ctx.db.select().from(profile).where(eq(profile.id, PROFILE_ID)).limit(1),
    ctx.db.select().from(stores).orderBy(desc(stores.shops), asc(stores.createdAt), asc(stores.id)),
  ])
  return { row: row ?? null, list }
}

function toShopping(row: ProfileRow | null, list: readonly StoreRow[]): Shopping {
  return {
    stores: list.map(toStore),
    memberships: Names.parse(row?.memberships ?? []),
    pickup: row?.pickup ?? false,
    area: row?.area ?? null,
    wishes: Names.parse(row?.wishes ?? []),
    cashback: Names.parse(row?.cashback ?? []),
    cards: Names.parse(row?.cards ?? []),
    saleWeeks: Sales.parse(row?.saleWeeks ?? []),
  }
}

/** The whole profile, as deals.shopping answers it. */
export async function readShopping(ctx: PluginContext): Promise<Shopping> {
  const { row, list } = await load(ctx)
  return toShopping(row, list)
}

/** What a hunt reads of the profile: pickup stays unknown until the owner said. */
export async function shoppingFacts(ctx: PluginContext): Promise<ShoppingFacts> {
  const { row, list } = await load(ctx)
  const p = toShopping(row, list)
  const orderedAt = list.filter((s) => s.ordered === true).map((s) => s.name)
  return { ...p, orderedAt, pickup: row?.pickup ?? null }
}

/** "35" in the owner's words to minor units; 0 clears. */
const amountOf = (n: number | undefined, currency: string): number | null | undefined =>
  n === undefined ? undefined : n === 0 ? null : toMinor(n, currency)

/** The change in words, before it runs: what a held write says (#1117). Pure. */
export function describeShopping(input: ShoppingInput): string | null {
  const parts: string[] = []
  const names = (xs: readonly string[] | undefined) => (xs ?? []).join(', ')
  const add = input.add ?? {}
  const remove = input.remove ?? {}
  if (add.stores?.length) parts.push(`add ${names(add.stores)} to your stores`)
  if (add.ordered?.length) parts.push(`note you have ordered at ${names(add.ordered)}`)
  if (add.memberships?.length) parts.push(`add the membership ${names(add.memberships)}`)
  if (add.cashback?.length) parts.push(`add ${names(add.cashback)} to your cashback`)
  if (add.cards?.length) parts.push(`add the store card ${names(add.cards)}`)
  for (const w of add.wishes ?? []) parts.push(`add the wish "${w}"`)
  if (remove.stores?.length) parts.push(`take ${names(remove.stores)} out of your stores`)
  if (remove.ordered?.length) parts.push(`note you never ordered at ${names(remove.ordered)}`)
  if (remove.memberships?.length) parts.push(`take out the membership ${names(remove.memberships)}`)
  if (remove.cashback?.length) parts.push(`take ${names(remove.cashback)} out of your cashback`)
  if (remove.cards?.length) parts.push(`take out the store card ${names(remove.cards)}`)
  for (const w of remove.wishes ?? []) parts.push(`take out the wish "${w}"`)
  if (input.pickup !== undefined) parts.push(input.pickup ? 'pickup is fine' : 'no pickup')
  if (input.area !== undefined) {
    parts.push(input.area === '' ? 'clear your area' : `set your area to ${input.area}`)
  }
  const s = input.store
  if (s !== undefined) {
    const cur = s.currency === undefined ? '' : ` ${s.currency.toUpperCase()}`
    const bits = [
      s.shops === undefined ? null : s.shops ? 'you shop there' : "you don't shop there",
      s.freeDeliveryMin === undefined
        ? null
        : s.freeDeliveryMin === 0
          ? 'no free-delivery minimum'
          : `free delivery from ${String(s.freeDeliveryMin)}${cur}`,
      s.delivery === undefined
        ? null
        : s.delivery === 0
          ? 'no delivery fee kept'
          : `delivery ${String(s.delivery)}${cur}`,
      s.pickup === undefined ? null : s.pickup ? 'free pickup' : 'no pickup there',
    ].filter((b) => b !== null)
    parts.push(`${s.name}: ${bits.length > 0 ? bits.join(', ') : 'add it'}`)
  }
  if (input.saleWeek !== undefined) {
    const w = input.saleWeek
    parts.push(`add the sale "${w.name}" from ${w.from} to ${w.to}`)
  }
  if (input.endSaleWeek !== undefined) parts.push(`take out the sale "${input.endSaleWeek}"`)
  return parts.length === 0 ? null : `Change your shopping profile: ${parts.join('; ')}`
}

/** A list with these added (once, by their words, any case) and those taken out. */
function edit(
  list: readonly string[],
  add: readonly string[] | undefined,
  remove: readonly string[] | undefined,
  said: (what: 'added' | 'removed' | 'missing', name: string) => void,
): string[] {
  let out = [...list]
  for (const name of remove ?? []) {
    if (!out.some((x) => same(x, name))) {
      said('missing', name)
      continue
    }
    out = out.filter((x) => !same(x, name))
    said('removed', name)
  }
  for (const name of add ?? []) {
    if (out.some((x) => same(x, name))) continue
    out.push(name.trim())
    said('added', name)
  }
  return out
}

const LIST_WORDS: Readonly<Record<ListName, { one: string; max: number }>> = {
  memberships: { one: 'the membership', max: MAX_SHOP_LIST },
  wishes: { one: 'the wish', max: MAX_WISHES },
  cashback: { one: 'the cashback', max: MAX_SHOP_LIST },
  cards: { one: 'the store card', max: MAX_SHOP_LIST },
}

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)

/**
 * Applies a change to the profile and answers it whole, with what changed in words. A store named
 * for the first time is added; one taken out goes. Refuses a list past its size and a sale that
 * ends before it starts, changing nothing.
 */
export async function changeShopping(
  input: ShoppingInput,
  ctx: PluginContext,
): Promise<{ shopping: Shopping; note: string }> {
  const at = ctx.now().toISOString()
  const { row, list } = await load(ctx)
  const base = row ?? { ...EMPTY, createdAt: at, updatedAt: at }
  const next: ProfileRow = { ...base, updatedAt: at }
  const notes: string[] = []
  const add = input.add ?? {}
  const remove = input.remove ?? {}

  // The stores: by key, each kept apart until written.
  const byKey = new Map(list.map((s) => [s.key, { ...s }]))
  const touched = new Set<string>()
  const created = new Set<string>()
  const gone = new Set<string>()
  // A usual minimum only in the currency the home has used; USD only for an amount the owner types.
  const last = await lastCurrency(ctx)
  const currency = last ?? 'USD'
  const storeFor = (name: string, shops: boolean): StoreRow | null => {
    const key = storeKey(name)
    if (key === '') return null
    const had = byKey.get(key)
    if (had !== undefined) {
      touched.add(key)
      return had
    }
    const usual = last === null ? null : (USUAL_FREE_DELIVERY[key]?.[last] ?? null)
    const fresh: StoreRow = {
      id: randomUUIDv7(),
      name: name.trim(),
      key,
      shops,
      ordered: null,
      freeDeliveryMinMinor: usual,
      deliveryMinor: null,
      currency: usual === null ? null : last,
      pickup: false,
      rightCount: 0,
      wrongCount: 0,
      beatenCount: 0,
      createdAt: at,
      updatedAt: at,
    }
    byKey.set(key, fresh)
    touched.add(key)
    created.add(key)
    if (usual !== null && last !== null) {
      notes.push(
        `${fresh.name}: free delivery from ${formatMoney({ minor: usual, currency: last })} filled in, its usual minimum; correct it if yours differs`,
      )
    }
    return fresh
  }

  for (const name of remove.stores ?? []) {
    const key = storeKey(name)
    if (byKey.has(key)) {
      byKey.delete(key)
      touched.delete(key)
      gone.add(key)
      notes.push(`took ${name} out of your stores`)
    } else notes.push(`${name} wasn't in your stores`)
  }
  for (const name of add.stores ?? []) {
    const s = storeFor(name, true)
    if (s === null) continue
    if (created.has(s.key)) notes.push(`added ${s.name} to your stores`)
    else if (!s.shops) {
      s.shops = true
      notes.push(`${s.name}: you shop there`)
    }
  }
  for (const name of add.ordered ?? []) {
    const s = storeFor(name, true)
    if (s === null) continue
    s.ordered = true
    notes.push(`${s.name}: you have ordered there, so a first-order discount no longer counts`)
  }
  for (const name of remove.ordered ?? []) {
    const s = storeFor(name, false)
    if (s === null) continue
    s.ordered = false
    notes.push(`${s.name}: you never ordered there, so a first-order discount counts`)
  }
  const one = input.store
  if (one !== undefined) {
    const s = storeFor(one.name, one.shops ?? true)
    if (s !== null) {
      if (created.has(s.key) && !(add.stores ?? []).some((n) => storeKey(n) === s.key)) {
        notes.push(`added ${s.name} to your stores`)
      }
      if (one.shops !== undefined && s.shops !== one.shops) {
        s.shops = one.shops
        notes.push(`${s.name}: ${one.shops ? 'you shop there' : "you don't shop there"}`)
      }
      if (one.pickup !== undefined) {
        s.pickup = one.pickup
        notes.push(`${s.name}: ${one.pickup ? 'free pickup' : 'no pickup'}`)
      }
      if (one.freeDeliveryMin !== undefined || one.delivery !== undefined) {
        const cur = (one.currency ?? s.currency ?? currency).toUpperCase()
        // A new currency leaves the other amount, in the old one, behind.
        if (s.currency !== null && s.currency !== cur) {
          if (one.freeDeliveryMin === undefined) s.freeDeliveryMinMinor = null
          if (one.delivery === undefined) s.deliveryMinor = null
        }
        const min = amountOf(one.freeDeliveryMin, cur)
        const fee = amountOf(one.delivery, cur)
        if (min !== undefined) s.freeDeliveryMinMinor = min
        if (fee !== undefined) s.deliveryMinor = fee
        s.currency = s.freeDeliveryMinMinor === null && s.deliveryMinor === null ? null : cur
        // A usual minimum filled in just now is replaced by the owner's word.
        if (min !== undefined) {
          const said = notes.findIndex((n) => n.startsWith(`${s.name}: free delivery from`))
          if (said >= 0) notes.splice(said, 1)
          notes.push(
            min === null
              ? `${s.name}: no free-delivery minimum`
              : `${s.name}: free delivery from ${formatMoney({ minor: min, currency: cur })}`,
          )
        }
        if (fee !== undefined) {
          notes.push(
            fee === null
              ? `${s.name}: no delivery fee kept`
              : `${s.name}: delivery ${formatMoney({ minor: fee, currency: cur })} under it`,
          )
        }
      }
    }
  }

  // The lists.
  for (const name of ['memberships', 'wishes', 'cashback', 'cards'] as const) {
    const words = LIST_WORDS[name]
    const updated = edit(Names.parse(next[name]), add[name], remove[name], (what, item) => {
      const it = name === 'wishes' ? `"${item}"` : item
      notes.push(
        what === 'added'
          ? `added ${words.one} ${it}`
          : what === 'removed'
            ? `took out ${words.one} ${it}`
            : `${words.one} ${it} wasn't there`,
      )
    })
    if (updated.length > words.max) {
      throw new ActionError(
        'too_many',
        `Your profile keeps at most ${String(words.max)} ${name}: take one out first.`,
        409,
      )
    }
    next[name] = updated
  }

  if (input.pickup !== undefined) {
    next.pickup = input.pickup
    notes.push(input.pickup ? 'pickup at a store is fine' : 'no pickup: delivery only')
  }
  if (input.area !== undefined) {
    next.area = input.area === '' ? null : input.area
    notes.push(input.area === '' ? 'cleared your area' : `your area is ${input.area}`)
  }

  let sales = Sales.parse(next.saleWeeks)
  if (input.endSaleWeek !== undefined) {
    const name = input.endSaleWeek
    const had = sales.length
    sales = sales.filter((w) => !same(w.name, name))
    notes.push(sales.length < had ? `took out the sale "${name}"` : `no sale "${name}" to take out`)
  }
  if (input.saleWeek !== undefined) {
    const w = input.saleWeek
    if (w.to < w.from) {
      throw new ActionError('invalid_input', `The sale "${w.name}" ends before it starts.`, 400)
    }
    // A sale that ended says nothing any more (timing.ts looks only ahead): it makes room.
    const today = ctx.dayOf()
    const ended = sales.filter((s) => s.to < today && !same(s.name, w.name)).length
    if (ended > 0) {
      sales = sales.filter((s) => s.to >= today)
      notes.push(`took out ${ended === 1 ? '1 sale' : `${String(ended)} sales`} that ended`)
    }
    sales = [...sales.filter((s) => !same(s.name, w.name)), w].sort((a, b) =>
      a.from.localeCompare(b.from),
    )
    if (sales.length > MAX_SHOP_LIST) {
      throw new ActionError(
        'too_many',
        `Your profile keeps at most ${String(MAX_SHOP_LIST)} sales: take one out first.`,
        409,
      )
    }
    notes.push(`the sale "${w.name}" from ${w.from} to ${w.to}`)
  }
  next.saleWeeks = sales

  // Deletes first: a store taken out and named again in one change is a new row with its key.
  const writes: BatchItem<'sqlite'>[] = [...gone].map((key) =>
    ctx.db.delete(stores).where(eq(stores.key, key)),
  )
  for (const key of touched) {
    const s = byKey.get(key)
    if (s === undefined) continue
    if (created.has(key)) {
      writes.push(ctx.db.insert(stores).values(s))
      continue
    }
    writes.push(
      ctx.db
        .update(stores)
        .set({
          shops: s.shops,
          ordered: s.ordered,
          freeDeliveryMinMinor: s.freeDeliveryMinMinor,
          deliveryMinor: s.deliveryMinor,
          currency: s.currency,
          pickup: s.pickup,
          updatedAt: at,
        })
        .where(eq(stores.id, s.id)),
    )
  }
  const write = ctx.db
    .insert(profile)
    .values(next)
    .onConflictDoUpdate({
      target: profile.id,
      set: {
        pickup: next.pickup,
        area: next.area,
        memberships: next.memberships,
        wishes: next.wishes,
        cashback: next.cashback,
        cards: next.cards,
        saleWeeks: next.saleWeeks,
        updatedAt: at,
      },
    })
  await ctx.db.batch([write, ...writes])

  ctx.log.info(
    { stores: byKey.size, added: created.size, removed: gone.size, changes: notes.length },
    'shopping profile changed',
  )
  const after = await readShopping(ctx)
  const note = notes.length === 0 ? 'Nothing changed.' : `${capital(notes.join('; '))}.`
  return { shopping: after, note }
}
