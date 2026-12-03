// Quit That's held writes in words (#1117): a log, a new habit or a change Silas holds for the
// owner's Save names the habit as the owner knows it, never by its id, and says each value it
// sets, so a waiting list reads as the change. Core shows the line alone when it says every word
// and number of the input; a value it can't say (an id, an ISO time) still shows beside it.
import type { PluginContext } from '@silas/sdk'
import { eq } from 'drizzle-orm'
import type { z } from 'zod'
import type {
  addHabit,
  log,
  logDose,
  PlanSettings,
  Preset,
  settleDose,
  updateHabit,
} from '../contract.ts'
import { halfLifeWords, perDay } from '../shared.ts'
import { minuteOfDay } from './days.ts'
import { find } from './habits.ts'
import { findProduct } from './products.ts'
import { entries, habits, lookups } from './schema.ts'

type Plan = {
  [K in keyof z.output<typeof PlanSettings>]?: z.output<typeof PlanSettings>[K] | undefined
}
type Presets = readonly z.output<typeof Preset>[]

const onOff = (on: boolean) => (on ? 'on' : 'off')
const pad = (n: number) => String(n).padStart(2, '0')
/** 420 → "07:00". */
const hhmm = (minute: number) => `${pad(Math.floor(minute / 60) % 24)}:${pad(minute % 60)}`

/** The habit's name, as the owner knows it, for a name, an alias or an id. */
const habitName = async (ctx: PluginContext, ref: string) =>
  (await find(ctx, ref))?.name ?? ref.trim()

/** "start at 10 a day, down by 1 every 7 days, goal 0 a day", for the parts given. */
function planWords(plan: Plan): string {
  const parts: string[] = []
  if (plan.mode !== undefined) {
    parts.push(plan.mode === 'track' ? 'track only, no limit' : 'a step-down plan')
  }
  if (plan.startLimit !== undefined) {
    parts.push(
      plan.startLimit === null
        ? 'a baseline week first'
        : `start at ${String(plan.startLimit)} a day`,
    )
  }
  if (plan.stepBy !== undefined) parts.push(`down by ${String(plan.stepBy)}`)
  if (plan.stepEveryDays !== undefined) parts.push(`every ${String(plan.stepEveryDays)} days`)
  if (plan.goal !== undefined) parts.push(`goal ${String(plan.goal)} a day`)
  return parts.join(', ')
}

const presetWords = (presets: Presets) =>
  presets.length === 0
    ? 'no presets'
    : `presets ${presets.map((p) => `${p.name} (${String(p.amount)})`).join(', ')}`

/** The settings a new habit and a change share, a phrase each, in the input's order. */
function settingWords(s: {
  aliases?: readonly string[] | undefined
  plan?: Plan | undefined
  wakeStart?: number | undefined
  wakeEnd?: number | undefined
  amountUnit?: string | null | undefined
  presets?: Presets | undefined
  limitBy?: 'uses' | 'amount' | undefined
  byPotency?: boolean | undefined
  halfLifeMinutes?: number | null | undefined
}): string[] {
  const parts: string[] = []
  if (s.aliases !== undefined) {
    parts.push(s.aliases.length === 0 ? 'no other names' : `also called ${s.aliases.join(', ')}`)
  }
  if (s.plan !== undefined) {
    const words = planWords(s.plan)
    if (words !== '') parts.push(words)
  }
  if (s.wakeStart !== undefined) parts.push(`the day starts at ${hhmm(s.wakeStart)}`)
  if (s.wakeEnd !== undefined) parts.push(`the day ends at ${hhmm(s.wakeEnd)}`)
  if (s.amountUnit !== undefined) {
    parts.push(s.amountUnit === null ? 'no unit' : `counted in ${s.amountUnit}`)
  }
  if (s.presets !== undefined) parts.push(presetWords(s.presets))
  if (s.limitBy !== undefined) parts.push(`the limit counts ${s.limitBy}`)
  if (s.byPotency !== undefined) {
    parts.push(s.byPotency ? 'doses from potency' : 'doses given directly')
  }
  if (s.halfLifeMinutes !== undefined) {
    parts.push(
      s.halfLifeMinutes === null
        ? 'no half-life'
        : `a half-life of ${halfLifeWords(s.halfLifeMinutes)}`,
    )
  }
  return parts
}

/** When it happened, in the owner's day: "14:05" today, "Mon 14:05" on an earlier day. */
function whenWords(ctx: PluginContext, at: string): string {
  const then = new Date(at)
  const { timeZone } = ctx.owner()
  const clock = hhmm(minuteOfDay(then, timeZone))
  if (ctx.dayOf(then) === ctx.dayOf()) return clock
  const day = new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short' }).format(then)
  return `${day} ${clock}`
}

/**
 * A held log: "Log one Habit A had", "Log one Habit A had (2 units, Small)" or "Log a Habit A
 * urge waited out", with the time when it was earlier.
 */
export async function logLine(
  ctx: PluginContext,
  { habit, kind, at, amount, method }: z.output<typeof log.input>,
): Promise<string> {
  const row = await find(ctx, habit)
  const name = row?.name ?? habit.trim()
  const when = at === undefined ? '' : ` at ${whenWords(ctx, at)}`
  if (kind === 'waited') return `Log a ${name} urge waited out${when}`
  const unit = row?.amountUnit ?? null
  const how = [
    amount === undefined ? '' : `${String(amount)}${unit === null ? '' : ` ${unit}`}`,
    method ?? '',
  ].filter((s) => s !== '')
  return `Log one ${name} had${how.length === 0 ? '' : ` (${how.join(', ')})`}${when}`
}

/**
 * A held product log (#1360): "Log one Product A 500 ml", "Log 2 Product A session at 08:30".
 * The product by the name the owner knows, its size in its own unit.
 */
export async function doseLine(
  ctx: PluginContext,
  { product, habit, size, sizeUnit, uses, at }: z.output<typeof logDose.input>,
): Promise<string> {
  const row = habit === undefined ? undefined : await find(ctx, habit)
  const p = await findProduct(ctx, product, row?.id)
  const name = p?.name ?? product.trim()
  const unit = p?.sizeUnit ?? sizeUnit ?? null
  const sized =
    size === undefined
      ? ''
      : typeof size === 'string'
        ? ` ${size.trim()}`
        : ` ${perDay(size)}${unit === null ? '' : ` ${unit}`}`
  const how = uses === undefined || uses === 1 ? 'one' : String(uses)
  const when = at === undefined ? '' : ` at ${whenWords(ctx, at)}`
  return `Log ${how} ${name}${sized}${when}`
}

/**
 * A held answer to a waiting dose (#1360): "Log Product B 330 ml (the figure found)", "Log Product
 * B 330 ml at 110", or "Cancel Product B 330 ml"; null when the dose is gone. Never a source.
 */
export async function settleLine(
  ctx: PluginContext,
  { lookup, answer, dose, potencyPercent, size }: z.output<typeof settleDose.input>,
): Promise<string | null> {
  const [l] = await ctx.db
    .select({ name: lookups.name, size: lookups.size, sizeUnit: lookups.sizeUnit })
    .from(lookups)
    .where(eq(lookups.id, lookup))
  if (l === undefined) return null
  // A size given as text ("12 oz") reads as given; a number in the lookup's unit.
  const had =
    typeof size === 'string'
      ? ` ${size.trim()}`
      : (size ?? l.size) === null
        ? ''
        : ` ${perDay(size ?? l.size ?? 0)}${l.sizeUnit === null ? '' : ` ${l.sizeUnit}`}`
  const what = `${l.name}${had}`
  if (answer === 'cancel') return `Cancel ${what}, logging nothing`
  if (answer === 'again') return `Look ${l.name} up again`
  if (dose !== undefined) return `Log ${what} at ${perDay(dose)}`
  if (potencyPercent !== undefined) return `Log ${what} at ${perDay(potencyPercent)} %`
  return `Log ${what} (the figure found)`
}

/**
 * A held undo: the entry it takes back, "Take back Habit A had at 14:05" or "Take back the
 * Habit A urge waited out at 14:05"; null when the entry is gone.
 */
export async function undoLine(ctx: PluginContext, entryId: number): Promise<string | null> {
  const [entry] = await ctx.db
    .select({ habitId: entries.habitId, kind: entries.kind, at: entries.at })
    .from(entries)
    .where(eq(entries.id, entryId))
  if (entry === undefined) return null
  const [row] = await ctx.db
    .select({ name: habits.name })
    .from(habits)
    .where(eq(habits.id, entry.habitId))
  const name = row?.name ?? 'a habit'
  const when = whenWords(ctx, entry.at)
  return entry.kind === 'waited'
    ? `Take back the ${name} urge waited out at ${when}`
    : `Take back ${name} had at ${when}`
}

/** A held new habit: "Start tracking Habit A; also called ha; start at 10 a day". */
export function addLine({ name, ...rest }: z.output<typeof addHabit.input>): string {
  return [`Start tracking ${name.trim()}`, ...settingWords(rest)].join('; ')
}

/** A held change: "Change Habit A: rename it Habit B; fresh AI take on". */
export async function updateLine(
  ctx: PluginContext,
  input: z.output<typeof updateHabit.input>,
): Promise<string> {
  const { habit, name, plan, freshAi, easingLine, cueBefore, cueLadder, ...rest } = input
  const parts: string[] = []
  if (name !== undefined) parts.push(`rename it ${name.trim()}`)
  // A plan change restarts the plan from today, so the line says so.
  if (plan !== undefined) {
    const words = planWords(plan)
    parts.push(words === '' ? 'restart the plan' : `restart the plan: ${words}`)
  }
  parts.push(...settingWords(rest))
  if (freshAi !== undefined) parts.push(`fresh AI take ${onOff(freshAi)}`)
  if (easingLine !== undefined) parts.push(`easing line ${onOff(easingLine)}`)
  if (cueBefore !== undefined) parts.push(`cue before its usual hours ${onOff(cueBefore)}`)
  if (cueLadder !== undefined) {
    parts.push(
      cueLadder === 'cue'
        ? 'the cue comes as a light cue, then a message'
        : 'the cue comes as a message',
    )
  }
  const head = `Change ${await habitName(ctx, habit)}`
  return parts.length === 0 ? head : `${head}: ${parts.join('; ')}`
}
