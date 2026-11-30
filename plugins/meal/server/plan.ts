// The meal plan (ADR-0043): one ordered list of foods, each with a stable id its ticks follow
// and the folder it sits in, if any; the folders in order, empty ones too; and the pins. Its
// v0.1 form (data\meal-plan.json: groups of texts) is kept for the export, with the loose foods
// under a group named ''. A plan stored before ADR-0043 (meals with items in them) is upgraded
// when it is next read, ids untouched, and saved once as a 'migrate' version.
import { randomBytes } from 'node:crypto'
import { ActionError, type PluginContext } from '@silas/sdk'
import { asc, desc, lte } from 'drizzle-orm'
import type { LegacyPlan } from '../contract.ts'
import { sectionsFrom, type Section } from '../glance.ts'
import { planVersions } from './schema.ts'

export interface PlanFood {
  /** Short hex, unique within the plan; ticks (meal_checks.item) and history follow it. */
  id: string
  /** "rice (200 g)": the name, the amount in brackets. "optional" anywhere in it marks it optional. */
  text: string
  /** The folder it sits in, by name (one of plan.folders); absent: on the day's list itself. */
  folder?: string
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
  /** The day's list, in order. */
  foods: PlanFood[]
  /** Every folder, in order, empty ones too. A folder has no id: it is a name a food carries. */
  folders: string[]
  pins: PlanPin[]
}

/** No plan yet. One object, so a reader can tell it apart from an empty stored plan. */
export const EMPTY_PLAN: Plan = { split: [], foods: [], folders: [], pins: [] }

/** A new id, unused in `taken`. Ids are short: they're only unique within one owner's plan. */
export function newId(taken: ReadonlySet<string>): string {
  for (;;) {
    const id = randomBytes(4).toString('hex')
    if (!taken.has(id)) return id
  }
}

/** The group name a food carries in the records and the exports: its folder, or '' when loose. */
export const folderOf = (f: Pick<PlanFood, 'folder'>): string => f.folder ?? ''

const pinOf = (p: PlanPin | LegacyPlan['pins'][number]) => ({
  name: p.name,
  ...(p.days === undefined ? {} : { days: [...p.days] }),
  ...(p.everyDays === undefined ? {} : { everyDays: p.everyDays }),
  ...(p.start === undefined ? {} : { start: p.start }),
})

/**
 * The plan as v0.1 writes it: a group per folder in order, then a group named '' with the loose
 * foods, left out when there are none.
 */
export function toLegacy(plan: Plan): LegacyPlan {
  const groups = plan.folders.map((name) => ({
    name,
    items: plan.foods.filter((f) => f.folder === name).map((f) => f.text),
  }))
  const loose = plan.foods.filter((f) => f.folder === undefined).map((f) => f.text)
  return {
    split: [...plan.split],
    groups: loose.length === 0 ? groups : [...groups, { name: '', items: loose }],
    pins: plan.pins.map(pinOf),
  }
}

/**
 * A plan from texts in v0.1's shape (the PDF import, a fixture): a group becomes a folder, the
 * group named '' the loose foods. Each food keeps the id it had in `previous` (the same folder
 * and text first, then the same text anywhere), each pin keeps its id by name, and the rest get
 * new ones.
 */
export function fromLegacy(legacy: LegacyPlan, previous: Plan | null): Plan {
  const taken = new Set<string>()
  const byFolder = new Map<string, string[]>()
  const byText = new Map<string, string[]>()
  for (const f of previous?.foods ?? []) {
    const key = `${folderOf(f)}|${f.text}`
    byFolder.set(key, [...(byFolder.get(key) ?? []), f.id])
    byText.set(f.text, [...(byText.get(f.text) ?? []), f.id])
  }
  const take = (list: string[] | undefined): string | undefined => {
    while (list !== undefined && list.length > 0) {
      const id = list.shift()
      if (id !== undefined && !taken.has(id)) return id
    }
    return undefined
  }
  const folders: string[] = []
  const foods: PlanFood[] = []
  for (const g of legacy.groups) {
    if (g.name !== '' && !folders.includes(g.name)) folders.push(g.name)
    for (const text of g.items) {
      const id = take(byFolder.get(`${g.name}|${text}`)) ?? take(byText.get(text)) ?? newId(taken)
      taken.add(id)
      foods.push(g.name === '' ? { id, text } : { id, text, folder: g.name })
    }
  }
  const pinIds = new Map((previous?.pins ?? []).map((p) => [p.name, p.id]))
  const pins = legacy.pins.map((p) => {
    const known = pinIds.get(p.name)
    const id = known !== undefined && !taken.has(known) ? known : newId(taken)
    taken.add(id)
    return { id, ...pinOf(p) }
  })
  return { split: [...legacy.split], foods, folders, pins }
}

/** Every id in the plan, foods and pins. */
export function idsOf(plan: Plan): Set<string> {
  return new Set([...plan.foods.map((f) => f.id), ...plan.pins.map((p) => p.id)])
}

/** The plan with every folder a food names in `folders`, in the order they are first met. */
export function normalise(plan: Plan): Plan {
  const folders = [...plan.folders]
  for (const f of plan.foods) {
    if (f.folder !== undefined && !folders.includes(f.folder)) folders.push(f.folder)
  }
  return { ...plan, folders }
}

/** The list in order: a loose food on its own, a folder gathered at its first food, empty folders last. */
export const sectionsOf = (plan: Plan): Section<PlanFood>[] =>
  sectionsFrom(
    plan.foods.map((f) => ({ folder: f.folder ?? null, item: f })),
    plan.folders,
  )

/** The shape stored before ADR-0043: meals with their foods in them. */
interface OldPlan {
  groups: { name: string; items: { id: string; text: string }[] }[]
}

/** A stored row that is no plan: reading it fails rather than give an empty plan. */
const unreadable = () =>
  new ActionError(
    'bad_plan',
    "The newest saved meal plan can't be read, so the meal portal leaves it as it is.",
  )

/**
 * A stored plan in today's shape. One from before ADR-0043 (groups with items) becomes foods
 * carrying their group's name as their folder, with the folders in the groups' order and every
 * id untouched; `upgraded` says it was one. A row with neither foods nor groups, or without its
 * pins, throws 'bad_plan': read as an empty plan, the next save would keep it, and replacePlan
 * would drop the week's ticks.
 */
export function upgrade(raw: unknown): { plan: Plan; upgraded: boolean } {
  if (typeof raw !== 'object' || raw === null) throw unreadable()
  const r = raw as Partial<Plan> & Partial<OldPlan>
  if (!Array.isArray(r.pins) || (!Array.isArray(r.foods) && !Array.isArray(r.groups))) {
    throw unreadable()
  }
  const split = Array.isArray(r.split) ? [...r.split] : []
  const pins = [...r.pins]
  if (Array.isArray(r.groups) && !Array.isArray(r.foods)) {
    // A group named '' (as the export writes the loose foods) holds loose foods; the rest are
    // folders, each listed once.
    const groups = r.groups
    return {
      upgraded: true,
      plan: {
        split,
        foods: groups.flatMap((g) =>
          g.items.map((i) =>
            g.name === '' ? { id: i.id, text: i.text } : { id: i.id, text: i.text, folder: g.name },
          ),
        ),
        folders: [...new Set(groups.map((g) => g.name).filter((name) => name !== ''))],
        pins,
      },
    }
  }
  const foods = [...(r.foods ?? [])]
  const folders = Array.isArray(r.folders) ? [...r.folders] : []
  return { upgraded: false, plan: normalise({ split, foods, folders, pins }) }
}

// Per home (keyed by its database): the upgrade in progress, so two reads at once write one
// migrate row, and one home's upgrade never answers another's read.
const migrating = new WeakMap<PluginContext['db'], Promise<Plan>>()

/**
 * The newest stored plan, or EMPTY_PLAN with none. One stored before ADR-0043 is upgraded, ids
 * untouched, and saved once as a new version with `source: 'migrate'`; the week's ticks and the
 * history aren't touched. Every reader of the plan comes through here.
 */
export async function readPlan(ctx: PluginContext): Promise<Plan> {
  const [row] = await ctx.db.select().from(planVersions).orderBy(desc(planVersions.id)).limit(1)
  if (row === undefined) return EMPTY_PLAN
  const { plan, upgraded } = upgrade(row.plan)
  if (!upgraded) return plan
  const running = migrating.get(ctx.db)
  if (running !== undefined) return await running
  const upgrading = (async () => {
    // Still the newest row? A save that landed in between (another reader's migrate row, an
    // edit) is the plan now, and nothing is written over it.
    const [newest] = await ctx.db
      .select({ id: planVersions.id, plan: planVersions.plan })
      .from(planVersions)
      .orderBy(desc(planVersions.id))
      .limit(1)
    if (newest !== undefined && newest.id !== row.id) return upgrade(newest.plan).plan
    await savePlan(ctx, plan, 'migrate')
    ctx.log.info(
      { foods: plan.foods.length, folders: plan.folders.length },
      'meal plan upgraded to a list of foods',
    )
    return plan
  })().finally(() => {
    migrating.delete(ctx.db)
  })
  migrating.set(ctx.db, upgrading)
  return await upgrading
}

/**
 * The plan in force at `at` (UTC): the newest version saved by then, else the oldest one there
 * is (a day from before the first plan was stored), else EMPTY_PLAN. Only reads: an old shape is
 * upgraded in memory.
 */
export async function planAt(ctx: PluginContext, at: string): Promise<Plan> {
  const [then] = await ctx.db
    .select()
    .from(planVersions)
    .where(lte(planVersions.savedAt, at))
    .orderBy(desc(planVersions.id))
    .limit(1)
  const [row] =
    then === undefined
      ? await ctx.db.select().from(planVersions).orderBy(asc(planVersions.id)).limit(1)
      : [then]
  return row === undefined ? EMPTY_PLAN : upgrade(row.plan).plan
}

/** A new version of the plan, newest last. */
export async function savePlan(ctx: PluginContext, plan: Plan, source: string): Promise<void> {
  await ctx.db.insert(planVersions).values({ savedAt: ctx.now().toISOString(), source, plan })
}
