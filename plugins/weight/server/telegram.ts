// Weight in Telegram (ADR-0014, #680): today's weigh-in by one short message, answered by core
// without the assistant, so it costs no AI.
// - "/weight 80.0" saves today's weigh-in in the owner's unit through saveWeighIn, as weight.log
//   does; a decimal comma is taken too, and so is a unit after the number, with or without a space
//   ("/weight 220lb", "/weight 80 kg"). A weight in the other unit is converted to the owner's.
//   "/weight" alone says where today stands.
// - "weight 80.0" or "weight 220lb" sent alone (any case, spaces around) is claimed as "/weight".
//   Nothing else is: not a sentence, not two numbers, and never a bare number, which may answer
//   Silas's own question. The claim reads no table.
// - No date: another day still goes through the widget or Silas.
import { ActionError, defineCommand, type PluginContext } from '@silas/sdk'
import { daysAgo } from '../glance.ts'
import { dashboardOf, readRows, saveWeighIn, unitOf } from './save.ts'
import { average7Change, toLbs, toUnit, type Unit } from './stats.ts'

/** A unit as the owner may type it after the number. */
const UNIT = String.raw`lbs?|pounds?|kgs?|kilos?|kilograms?`
/**
 * "/weight"'s argument: a number as the owner types it (a sign, digits, then a decimal point or
 * comma and more digits) and, if typed, its unit. Any length and either sign, so saveWeighIn's
 * range line answers one out of range (#1194).
 */
const ARG = new RegExp(String.raw`^([-+]?\d+(?:[.,]\d{1,2})?)\s*(${UNIT})?\.?$`, 'i')
/** "weight 80.0" or "weight 220lb", the whole message. */
const CLAIM = new RegExp(String.raw`^\s*weight\s+(\d{1,4}(?:[.,]\d{1,2})?)\s*(${UNIT})?\s*$`, 'i')

/** The unit a typed unit word means. */
const unitOfWord = (word: string): Unit => (/^(?:lb|pound)/i.test(word) ? 'lb' : 'kg')

const one = (v: number) => v.toFixed(1)

function usage(ctx: PluginContext): string {
  return `Send /weight and today's weigh-in in ${unitOf(ctx)}, like /weight 80.0.`
}

/**
 * The trend after a weigh-in (#1434), led by the 7-day average, not the change from one single
 * weigh-in to the next: "7-day average 80.4, down 0.3 from the week before. 5 days in a row."
 * Each part is left out when its days have no weigh-in; a run of one day is no run.
 */
function trendLine(t: { avg7?: number; avg7Change?: number; streak: number }): string {
  const parts: string[] = []
  if (t.avg7 !== undefined) {
    const c = t.avg7Change
    const moved =
      c === undefined
        ? ''
        : Math.abs(c) < 0.05
          ? ', the same as the week before'
          : `, ${c < 0 ? 'down' : 'up'} ${one(Math.abs(c))} from the week before`
    parts.push(`7-day average ${one(t.avg7)}${moved}.`)
  }
  if (t.streak > 1) parts.push(`${String(t.streak)} days in a row.`)
  return parts.join(' ')
}

/** "/weight" alone: today's weigh-in and its trend, or when the last one was. */
async function today(ctx: PluginContext): Promise<string> {
  const d = await dashboardOf(ctx)
  if (d.todayEntry !== null) {
    const trend = trendLine({
      ...average7Change(await readRows(ctx), d.today, d.unit),
      streak: d.streak,
    })
    return `Today's weigh-in: ${one(d.todayEntry.weight)} ${d.unit}.${trend === '' ? '' : ` ${trend}`}`
  }
  return d.current === null
    ? 'No weigh-in yet today, and none before it.'
    : `No weigh-in yet today. Last weighed ${daysAgo(d.current.date, d.today)}: ${one(d.current.weight)} ${d.unit}.`
}

export function weightCommand() {
  return defineCommand({
    command: 'weight',
    description:
      'Log today\'s weigh-in: /weight 80.0 or /weight 80lb. Sending "weight 80.0" works too',
    claim: (text) => {
      const m = CLAIM.exec(text)
      if (m?.[1] === undefined) return null
      return m[2] === undefined ? m[1] : `${m[1]} ${m[2]}`
    },
    run: async (arg, ctx) => {
      const typed = arg.trim()
      if (typed === '') return { text: await today(ctx) }
      const m = ARG.exec(typed)
      if (m?.[1] === undefined) return { text: usage(ctx) }
      const value = Number(m[1].replace(',', '.'))
      const unit = unitOf(ctx)
      const said = m[2] === undefined ? unit : unitOfWord(m[2])
      // In the other unit: converted to the owner's, the unit the log and the widget keep.
      const weight = said === unit ? value : toUnit(toLbs(value, said), unit)
      let done: Awaited<ReturnType<typeof saveWeighIn>>
      try {
        done = await saveWeighIn(ctx, { weight })
      } catch (err) {
        if (err instanceof ActionError && err.code === 'out_of_range') return { text: err.message }
        throw err
      }
      const from = said === unit ? '' : ` (${one(value)} ${said})`
      const was = done.replaced === undefined ? '' : `, replacing ${one(done.replaced)}`
      // The trend comes back with the save, so a saved weigh-in is never answered as a failure.
      const trend = trendLine(done)
      const saved = `Saved ${one(done.saved.weight)} ${done.unit}${from}${was}.`
      return { text: trend === '' ? saved : `${saved} ${trend}` }
    },
  })
}
