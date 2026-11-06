// meal.change_plan: structured changes to the plan, with no AI (#138). Silas reads the plan with
// meal.plan and names items, pins and groups by their text, through the same matcher as /check
// (textMatches in week.ts): an exact name first, then a part. Unlike /check, which ticks the first
// item a part fits, a name that fits several is refused with the candidates, and an item may also
// be named "Group: item". The changes apply in order to a copy, so one bad change saves none.
import { ActionError } from '@silas/sdk'
import type { z } from 'zod'
import { PINS, type changePlan } from '../contract.ts'
import { idsOf, newId, type Plan, type PlanItem, type PlanPin } from './plan.ts'
import { textMatches } from './week.ts'

export type Change = z.output<typeof changePlan.input>['changes'][number]

type Group = Plan['groups'][number]

/** At most this many candidates go in an error, so it stays short. */
const LIST = 30

/** The one entry `words` names, or an ActionError listing what it could have meant. */
function pick<T>(
  list: readonly T[],
  words: string,
  what: string,
  names: (t: T) => readonly string[],
  label: (t: T) => string,
): T {
  const { exact, part } = textMatches(list, words, names)
  const hit =
    exact.length === 1 ? exact[0] : exact.length === 0 && part.length === 1 ? part[0] : undefined
  if (hit !== undefined) return hit
  const several = exact.length > 1 ? exact : part
  const shown = (several.length > 1 ? several : list).map(label)
  const more = shown.length > LIST ? `; and ${String(shown.length - LIST)} more` : ''
  const listed = `${shown.slice(0, LIST).join('; ')}${more}`
  if (several.length > 1) {
    throw new ActionError(
      'ambiguous',
      `"${words}" fits more than one ${what}: ${listed}. Name one exactly.`,
      409,
    )
  }
  throw new ActionError(
    'no_match',
    list.length === 0
      ? `No ${what} matching "${words}": the plan has none.`
      : `No ${what} matching "${words}". The plan has: ${listed}.`,
    404,
  )
}

function need<K extends Exclude<keyof Change, 'op'>>(
  change: Change,
  field: K,
): NonNullable<Change[K]> {
  const value = change[field]
  if (value === undefined) {
    throw new ActionError('invalid_change', `${change.op} needs ${field}.`, 400)
  }
  return value
}

/** A pin's schedule from a change: weekdays, or every so many days counted from today. */
function scheduleOf(change: Change, today: string): Omit<PlanPin, 'id' | 'name'> {
  if (change.days !== undefined && change.everyDays !== undefined) {
    throw new ActionError('invalid_change', `${change.op} takes days or everyDays, not both.`, 400)
  }
  if (change.days !== undefined) return { days: [...new Set(change.days)] }
  if (change.everyDays !== undefined) {
    return { everyDays: change.everyDays, start: today }
  }
  throw new ActionError('invalid_change', `${change.op} needs days or everyDays.`, 400)
}

const when = (p: Omit<PlanPin, 'id' | 'name'>): string =>
  p.days !== undefined
    ? `on ${p.days.join('/')}`
    : `every ${String(p.everyDays ?? 0)} days from ${p.start ?? ''}`

/**
 * The plan with every change made in order, and a one-line summary of what changed. New items
 * and pins get new ids; renamed and moved ones keep theirs, so their ticks follow them. `today`
 * (YYYY-MM-DD) is the first day of an every-so-many-days pin.
 */
export function applyChanges(
  current: Plan,
  changes: readonly Change[],
  today: string,
): { plan: Plan; summary: string } {
  const plan: Plan = structuredClone(current)
  const taken = idsOf(plan)
  const fresh = () => {
    const id = newId(taken)
    taken.add(id)
    return id
  }
  const group = (words: string): Group =>
    pick(
      plan.groups,
      words,
      'meal group',
      (g) => [g.name],
      (g) => g.name,
    )
  const item = (words: string): { group: Group; item: PlanItem } => {
    const all = plan.groups.flatMap((g) => g.items.map((i) => ({ group: g, item: i })))
    return pick(
      all,
      words,
      'item',
      (e) => [e.item.text, `${e.group.name}: ${e.item.text}`],
      (e) => `${e.group.name}: ${e.item.text}`,
    )
  }
  const pin = (words: string): PlanPin =>
    pick(
      plan.pins,
      words,
      'pin',
      (p) => [p.name],
      (p) => p.name,
    )
  const refuseTaken = (names: readonly string[], name: string, what: string) => {
    if (names.some((n) => n.toLowerCase() === name.toLowerCase())) {
      throw new ActionError('exists', `The plan already has the ${what} "${name}".`, 409)
    }
  }
  /** Two items with one text in one group could never be named apart again. */
  const refuseTwin = (g: Group, text: string, self?: PlanItem) => {
    if (g.items.some((i) => i !== self && i.text.toLowerCase() === text.toLowerCase())) {
      throw new ActionError('exists', `${g.name} already has "${text}".`, 409)
    }
  }

  const did: string[] = []
  const apply = (change: Change): string => {
    switch (change.op) {
      case 'add_item': {
        const g = group(need(change, 'group'))
        const text = need(change, 'text')
        refuseTwin(g, text)
        g.items.push({ id: fresh(), text })
        return `added ${text} to ${g.name}`
      }
      case 'remove_item': {
        const hit = item(need(change, 'item'))
        hit.group.items = hit.group.items.filter((i) => i !== hit.item)
        return `removed ${hit.item.text} from ${hit.group.name}`
      }
      case 'rename_item': {
        const hit = item(need(change, 'item'))
        const text = need(change, 'text')
        refuseTwin(hit.group, text, hit.item)
        const was = hit.item.text
        hit.item.text = text
        return `changed ${was} to ${text} in ${hit.group.name}`
      }
      case 'move_item': {
        const hit = item(need(change, 'item'))
        const to = group(need(change, 'group'))
        if (to === hit.group) return `${hit.item.text} is already in ${to.name}`
        refuseTwin(to, hit.item.text)
        hit.group.items = hit.group.items.filter((i) => i !== hit.item)
        to.items.push(hit.item)
        return `moved ${hit.item.text} to ${to.name}`
      }
      case 'add_group': {
        const name = need(change, 'group')
        // The checklist shows pins under their own "Pins" heading, so a meal can't take it.
        refuseTaken([...plan.groups.map((g) => g.name), PINS], name, 'meal group')
        plan.groups.push({ name, items: [] })
        return `added the meal group ${name}`
      }
      case 'remove_group': {
        const g = group(need(change, 'group'))
        plan.groups = plan.groups.filter((x) => x !== g)
        return `removed ${g.name} and its ${String(g.items.length)} items`
      }
      case 'set_split': {
        plan.split = [...need(change, 'split')]
        return `set the training split to ${plan.split.join(', ')}`
      }
      case 'add_pin': {
        const name = need(change, 'text')
        refuseTaken(
          plan.pins.map((p) => p.name),
          name,
          'pin',
        )
        const schedule = scheduleOf(change, today)
        plan.pins.push({ id: fresh(), name, ...schedule })
        return `added the pin ${name}, ${when(schedule)}`
      }
      case 'remove_pin': {
        const p = pin(need(change, 'item'))
        plan.pins = plan.pins.filter((x) => x !== p)
        return `removed the pin ${p.name}`
      }
      case 'reschedule_pin': {
        const p = pin(need(change, 'item'))
        const schedule = scheduleOf(change, today)
        plan.pins = plan.pins.map((x) => (x === p ? { id: p.id, name: p.name, ...schedule } : x))
        return `${p.name} is now due ${when(schedule)}`
      }
    }
  }
  changes.forEach((change, i) => {
    try {
      did.push(apply(change))
    } catch (err) {
      if (err instanceof ActionError && changes.length > 1) {
        const n = String(i + 1)
        throw new ActionError(
          err.code,
          `Change ${n} (${change.op}): ${err.message} Nothing was saved.`,
          err.status,
        )
      }
      throw err
    }
  })
  const line = did.join('; ')
  return { plan, summary: `${line.charAt(0).toUpperCase()}${line.slice(1)}.` }
}
