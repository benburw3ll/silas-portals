// meal.change_plan: structured changes to the plan, with no AI (#138). Silas reads the plan with
// meal.plan and names foods, pins and folders by their text, through the same matcher as /check
// (textMatches in week.ts): an exact name first, then a part. Unlike /check, which ticks the first
// food a part fits, a name that fits several is refused with the candidates, and a food in a
// folder may also be named "Folder: text". A food or pin named by its `id` (the widget's way) is
// that one or none: no part matches, so a stale view can't hit another. The changes apply in
// order to a copy, so one bad change saves none. `add_group`, `remove_group` and `group` are the
// folder ops' old names. `set_optional` writes or drops the word "optional" in a food's text, which
// is what makes a food optional (#1121).
import { ActionError } from '@silas/sdk'
import type { z } from 'zod'
import { PINS, type changePlan } from '../contract.ts'
import { idsOf, newId, type Plan, type PlanFood, type PlanPin } from './plan.ts'
import { textMatches } from './week.ts'

export type Change = z.output<typeof changePlan.input>['changes'][number]

/** At most this many candidates go in an error, so it stays short. */
const LIST = 30

/** A food's names: its text, and "Folder: text" when it is in one. */
export const namesOf = (f: PlanFood): string[] =>
  f.folder === undefined ? [f.text] : [f.text, `${f.folder}: ${f.text}`]

/** A food as the summary names it. */
const labelOf = (f: PlanFood): string => namesOf(f).at(-1) ?? f.text

/** The one entry `words` names, or an ActionError listing what it could have meant. */
function pick<T>(
  list: readonly T[],
  words: string,
  what: string,
  names: (t: T) => readonly string[],
  label: (t: T) => string,
): T {
  const { exact, part } = textMatches(list, words, names)
  // The words as one entry's full name beat the same words as another's short name, so a loose
  // food and a folder food with one text can still be told apart (ADR-0043).
  const q = words.toLowerCase()
  const full = exact.filter((t) => label(t).toLowerCase() === q)
  const hit =
    full.length === 1
      ? full[0]
      : exact.length === 1
        ? exact[0]
        : exact.length === 0 && part.length === 1
          ? part[0]
          : undefined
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

/** The folder a change names, under its new name or its old one, or undefined for none. */
const folderNamed = (change: Change): string | undefined => change.folder ?? change.group

/** The folder an op on a folder needs, under either name; the error names the new one. */
function needFolder(change: Change): string {
  const name = folderNamed(change)
  if (name === undefined) {
    throw new ActionError('invalid_change', `${change.op} needs folder.`, 400)
  }
  return name
}

/** The entry with this id: that one or none, so a stale id never lands on another. */
function byId<T extends { id: string }>(list: readonly T[], id: string, what: string): T {
  const hit = list.find((t) => t.id === id)
  if (hit === undefined) {
    throw new ActionError(
      'no_match',
      `No ${what} with the id ${id}: the plan has changed. Reload it and try again.`,
      404,
    )
  }
  return hit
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

/**
 * What makes a food optional (week.ts `optionalItem`): the word anywhere in its text, or in its
 * folder's name.
 */
const OPTIONAL = /optional/i

/** A food's text made optional (#1121): "Rice (1 cup)" as "Rice (1 cup, optional)". */
export const withOptional = (text: string): string =>
  text.endsWith(')') ? `${text.slice(0, -1)}, optional)` : `${text} (optional)`

/** A food's text with the word "optional" taken out (#1121), with what held it. */
export const withoutOptional = (text: string): string =>
  text
    .replace(/\s*\(\s*optional\s*\)/gi, '')
    .replace(/\s*,\s*optional\b/gi, '')
    .replace(/\boptional\s*,\s*/gi, '')
    .replace(/\s*[-–—:]?\s*\boptional\b\s*[-–—:]?\s*/gi, ' ')
    .replace(/\(\s*\)/g, '')
    .replace(/\s+/g, ' ')
    .trim()

/** One change in words, from its input alone (#1117): every name and number it holds, op aside. */
function changeWords(c: Change): string {
  const name = c.item ?? c.id ?? ''
  const folder = c.folder ?? c.group
  const schedule =
    c.days !== undefined
      ? ` on ${c.days.join('/')}`
      : c.everyDays !== undefined
        ? ` every ${String(c.everyDays)} days`
        : ''
  switch (c.op) {
    case 'add_item':
      return `Add ${c.text ?? ''}${folder === undefined ? '' : ` to ${folder}`}`
    case 'remove_item':
      return `Remove ${name}`
    case 'rename_item':
      return `Change ${name} to ${c.text ?? ''}`
    case 'move_item':
      return folder === undefined ? `Move ${name} out of its folder` : `Move ${name} to ${folder}`
    case 'add_folder':
    case 'add_group':
      return `Add the folder ${folder ?? ''}`
    case 'rename_folder':
      return `Rename the folder ${folder ?? ''} to ${c.text ?? ''}`
    case 'remove_folder':
    case 'remove_group':
      return `Remove the folder ${folder ?? ''}`
    case 'set_split':
      return `Set the training split to ${(c.split ?? []).join(', ')}`
    case 'add_pin':
      return `Add the pin ${c.text ?? ''}${schedule}`
    case 'remove_pin':
      return `Remove the pin ${name}`
    case 'reschedule_pin':
      return `Move ${name} to be due${schedule}`
    case 'set_optional':
      return `Make ${name} ${c.optional === false ? 'required' : 'optional'}`
  }
}

/** A held change_plan call in words (#1117): its changes in order, "; " between them. */
export const changesLine = (changes: readonly Change[]): string =>
  changes.map(changeWords).join('; ')

const when = (p: Omit<PlanPin, 'id' | 'name'>): string =>
  p.days !== undefined
    ? `on ${p.days.join('/')}`
    : `every ${String(p.everyDays ?? 0)} days from ${p.start ?? ''}`

/**
 * The plan with every change made in order, and a one-line summary of what changed. New foods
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
  const folder = (words: string): string =>
    pick(
      plan.folders,
      words,
      'folder',
      (name) => [name],
      (name) => name,
    )
  /** The food a change names: by its id when it has one, else by `item`. */
  const food = (change: Change): PlanFood =>
    change.id === undefined
      ? pick(plan.foods, need(change, 'item'), 'food', namesOf, labelOf)
      : byId(plan.foods, change.id, 'food')
  const pin = (change: Change): PlanPin =>
    change.id === undefined
      ? pick(
          plan.pins,
          need(change, 'item'),
          'pin',
          (p) => [p.name],
          (p) => p.name,
        )
      : byId(plan.pins, change.id, 'pin')
  const refuseTaken = (names: readonly string[], name: string, what: string) => {
    if (names.some((n) => n.toLowerCase() === name.toLowerCase())) {
      throw new ActionError('exists', `The plan already has the ${what} "${name}".`, 409)
    }
  }
  /** A folder name in use, or the pins' heading ("Pins" in the exports and on the list). */
  const refuseFolderName = (others: readonly string[], name: string) => {
    if (name.toLowerCase() === PINS.toLowerCase()) {
      throw new ActionError(
        'exists',
        `"${PINS}" is the heading the pins are listed under, so no folder can take it.`,
        409,
      )
    }
    refuseTaken(others, name, 'folder')
  }
  /** Two foods with one text in one folder, or both loose, could never be named apart again. */
  const refuseTwin = (into: string | undefined, text: string, self?: PlanFood) => {
    const twin = plan.foods.some(
      (f) => f !== self && f.folder === into && f.text.toLowerCase() === text.toLowerCase(),
    )
    if (twin) {
      throw new ActionError('exists', `${into ?? 'The list'} already has "${text}".`, 409)
    }
  }
  /** Puts a food after the last food of its folder, or at the list's end. */
  const place = (f: PlanFood) => {
    const rest = plan.foods.filter((x) => x !== f)
    const last = f.folder === undefined ? -1 : rest.findLastIndex((x) => x.folder === f.folder)
    plan.foods = last < 0 ? [...rest, f] : [...rest.slice(0, last + 1), f, ...rest.slice(last + 1)]
  }
  const named = (f: PlanFood) => f.folder ?? 'the list'

  const did: string[] = []
  const apply = (change: Change): string => {
    switch (change.op) {
      case 'add_item': {
        const text = need(change, 'text')
        const to = folderNamed(change)
        const into = to === undefined ? undefined : folder(to)
        refuseTwin(into, text)
        const f: PlanFood =
          into === undefined ? { id: fresh(), text } : { id: fresh(), text, folder: into }
        place(f)
        return `added ${text} to ${named(f)}`
      }
      case 'remove_item': {
        const f = food(change)
        plan.foods = plan.foods.filter((x) => x !== f)
        return `removed ${f.text} from ${named(f)}`
      }
      case 'rename_item': {
        const f = food(change)
        const text = need(change, 'text')
        refuseTwin(f.folder, text, f)
        const was = f.text
        f.text = text
        return `changed ${was} to ${text} in ${named(f)}`
      }
      case 'move_item': {
        const f = food(change)
        const to = folderNamed(change)
        const into = to === undefined ? undefined : folder(to)
        if (into === f.folder) return `${f.text} is already in ${named(f)}`
        refuseTwin(into, f.text)
        if (into === undefined) {
          // Out of its folder: it stays where it is on the list.
          delete f.folder
          return `moved ${f.text} out of its folder`
        }
        f.folder = into
        place(f)
        return `moved ${f.text} to ${into}`
      }
      case 'add_folder':
      case 'add_group': {
        const name = needFolder(change)
        refuseFolderName(plan.folders, name)
        plan.folders.push(name)
        return `added the folder ${name}`
      }
      case 'rename_folder': {
        const was = folder(needFolder(change))
        const name = need(change, 'text')
        // Its own name, in any case, is free: "breakfast" may become "Breakfast".
        refuseFolderName(
          plan.folders.filter((x) => x !== was),
          name,
        )
        plan.folders = plan.folders.map((x) => (x === was ? name : x))
        for (const f of plan.foods) if (f.folder === was) f.folder = name
        return `renamed the folder ${was} to ${name}`
      }
      case 'remove_folder':
      case 'remove_group': {
        const name = folder(needFolder(change))
        // Its foods go onto the list: one that would twin a loose food could never be named again.
        for (const f of plan.foods) if (f.folder === name) refuseTwin(undefined, f.text, f)
        plan.folders = plan.folders.filter((x) => x !== name)
        let kept = 0
        for (const f of plan.foods) {
          if (f.folder !== name) continue
          delete f.folder
          kept++
        }
        return `removed the folder ${name}; its ${String(kept)} foods stay on the list`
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
        const p = pin(change)
        plan.pins = plan.pins.filter((x) => x !== p)
        return `removed the pin ${p.name}`
      }
      case 'reschedule_pin': {
        const p = pin(change)
        const schedule = scheduleOf(change, today)
        plan.pins = plan.pins.map((x) => (x === p ? { id: p.id, name: p.name, ...schedule } : x))
        return `${p.name} is now due ${when(schedule)}`
      }
      case 'set_optional': {
        // A food is optional by the word in its text (v0.1's rule), so the op writes or drops it;
        // the food keeps its id, and its ticks with it (#1121).
        const f = food(change)
        const want = need(change, 'optional')
        const byFolder = f.folder !== undefined && OPTIONAL.test(f.folder)
        if (want && byFolder) return `${f.text} is already optional: its folder makes it so`
        if (!want && byFolder) {
          throw new ActionError(
            'optional_folder',
            `${f.text} is in the folder ${f.folder ?? ''}, which makes every food in it optional. Move it out of that folder to make it required.`,
            409,
          )
        }
        if (OPTIONAL.test(f.text) === want) {
          return `${f.text} is already ${want ? 'optional' : 'required'}`
        }
        const text = want ? withOptional(f.text) : withoutOptional(f.text)
        if (text === '' || OPTIONAL.test(text) !== want) {
          throw new ActionError(
            'cant_change',
            `Couldn't make ${f.text} ${want ? 'optional' : 'required'} by its words: rename it instead.`,
            409,
          )
        }
        refuseTwin(f.folder, text, f)
        f.text = text
        return `made ${text} ${want ? 'optional' : 'required'}`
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
