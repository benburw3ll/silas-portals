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
import { dashboardOf, saveWeighIn, unitOf } from './save.ts'
import { toLbs, toUnit, type Unit } from './stats.ts'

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
/** The sign from the rounded value, so -0.04 reads "0.0". */
const signed = (v: number) => {
  const r = one(Math.abs(v))
  return `${Number(r) === 0 ? '' : v > 0 ? '+' : '-'}${r}`
}

function usage(ctx: PluginContext): string {
  return `Send /weight and today's weigh-in in ${unitOf(ctx)}, like /weight 80.0.`
}

type Dash = Awaited<ReturnType<typeof dashboardOf>>

function changeLine(d: Dash): string {
  return d.change7 === null
    ? 'no weigh-in 7 days back'
    : `7-day change ${signed(d.change7.delta)} ${d.unit} (since ${d.change7.from.date})`
}

/** "/weight" alone: today's weigh-in and its 7-day change, or the last day there was one. */
async function today(ctx: PluginContext): Promise<string> {
  const d = await dashboardOf(ctx)
  if (d.todayEntry !== null) {
    return `Today's weigh-in: ${one(d.todayEntry.weight)} ${d.unit}, ${changeLine(d)}.`
  }
  return d.current === null
    ? 'No weigh-in yet today, and none before it.'
    : `No weigh-in yet today. The last was on ${d.current.date}.`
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
      const saved = `Saved ${one(done.saved.weight)} ${done.unit}${from} for ${done.saved.date}${was}`
      // Saved already: a failed read for the change still says so, so it isn't sent twice.
      try {
        return { text: `${saved}; ${changeLine(await dashboardOf(ctx))}.` }
      } catch (err) {
        ctx.log.warn({ err }, 'weigh-in saved, its 7-day change unread')
        return { text: `${saved}.` }
      }
    },
  })
}
