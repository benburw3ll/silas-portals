// The meal plan with stable ids, and its v0.1 form (data\meal-plan.json: texts only). Items and
// pins carry ids so ticks follow them; groups and split days are matched by name, as in v0.1.
import { randomBytes } from 'node:crypto'
import type { LegacyPlan } from '../contract.ts'

export interface PlanItem {
  id: string
  text: string
}

export interface PlanPin {
  id: string
  name: string
  /** Weekdays it's due ("Mon".."Sun"), or */
  days?: string[]
  /** every so many days from `start` (YYYY-MM-DD). */
  everyDays?: number
  start?: string
}

export interface Plan {
  split: string[]
  groups: { name: string; items: PlanItem[] }[]
  pins: PlanPin[]
}

/** A new id, unused in `taken`. Ids are short: they're only unique within one owner's plan. */
export function newId(taken: ReadonlySet<string>): string {
  for (;;) {
    const id = randomBytes(4).toString('hex')
    if (!taken.has(id)) return id
  }
}

const pinOf = (p: PlanPin | LegacyPlan['pins'][number]) => ({
  name: p.name,
  ...(p.days === undefined ? {} : { days: [...p.days] }),
  ...(p.everyDays === undefined ? {} : { everyDays: p.everyDays }),
  ...(p.start === undefined ? {} : { start: p.start }),
})

/** The plan as v0.1 writes it. */
export function toLegacy(plan: Plan): LegacyPlan {
  return {
    split: [...plan.split],
    groups: plan.groups.map((g) => ({ name: g.name, items: g.items.map((i) => i.text) })),
    pins: plan.pins.map(pinOf),
  }
}

/**
 * A v0.1 plan with ids: each item keeps the id it had in `previous` (same group and text first,
 * then the same text in any group), each pin keeps its id by name, and the rest get new ones.
 */
export function fromLegacy(legacy: LegacyPlan, previous: Plan | null): Plan {
  const taken = new Set<string>()
  const byGroup = new Map<string, string[]>()
  const byText = new Map<string, string[]>()
  for (const g of previous?.groups ?? []) {
    for (const i of g.items) {
      byGroup.set(`${g.name}|${i.text}`, [...(byGroup.get(`${g.name}|${i.text}`) ?? []), i.id])
      byText.set(i.text, [...(byText.get(i.text) ?? []), i.id])
    }
  }
  const take = (list: string[] | undefined): string | undefined => {
    while (list !== undefined && list.length > 0) {
      const id = list.shift()
      if (id !== undefined && !taken.has(id)) return id
    }
    return undefined
  }
  const groups = legacy.groups.map((g) => ({
    name: g.name,
    items: g.items.map((text) => {
      const id = take(byGroup.get(`${g.name}|${text}`)) ?? take(byText.get(text)) ?? newId(taken)
      taken.add(id)
      return { id, text }
    }),
  }))
  const pinIds = new Map((previous?.pins ?? []).map((p) => [p.name, p.id]))
  const pins = legacy.pins.map((p) => {
    const known = pinIds.get(p.name)
    const id = known !== undefined && !taken.has(known) ? known : newId(taken)
    taken.add(id)
    return { id, ...pinOf(p) }
  })
  return { split: [...legacy.split], groups, pins }
}

/** Every id in the plan, items and pins. */
export function idsOf(plan: Plan): Set<string> {
  return new Set([
    ...plan.groups.flatMap((g) => g.items.map((i) => i.id)),
    ...plan.pins.map((p) => p.id),
  ])
}
