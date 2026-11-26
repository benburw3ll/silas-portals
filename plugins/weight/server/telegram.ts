// Weight in Telegram (ADR-0014, #680): today's weigh-in by one short message, answered by core
// without the assistant, so it costs no AI.
// - "/weight 80.0" saves today's weigh-in in the owner's unit through saveWeighIn, as weight.log
//   does; a decimal comma is taken too. "/weight" alone says where today stands.
// - "weight 80.0" sent alone (any case, spaces around) is claimed as "/weight 80.0". Nothing else
//   is: not a sentence, not a unit after the number, not two numbers, and never a bare number,
//   which may answer Silas's own question. The claim reads no table.
// - No date: another day still goes through the widget or Silas.
import { ActionError, defineCommand, type PluginContext } from '@silas/sdk'
import { dashboardOf, saveWeighIn, unitOf } from './save.ts'

/**
 * A number as the owner types it: a sign, digits, then a decimal point or comma and more digits.
 * Any length and either sign, so saveWeighIn's range line answers one out of range (#1194).
 */
const NUMBER = /^[-+]?\d+(?:[.,]\d{1,2})?$/
/** "weight 80.0", the whole message. */
const CLAIM = /^\s*weight\s+(\d{1,4}(?:[.,]\d{1,2})?)\s*$/i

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
    description: 'Log today\'s weigh-in: /weight 80.0. Sending "weight 80.0" works too',
    claim: (text) => CLAIM.exec(text)?.[1] ?? null,
    run: async (arg, ctx) => {
      const typed = arg.trim()
      if (typed === '') return { text: await today(ctx) }
      if (!NUMBER.test(typed)) return { text: usage(ctx) }
      let done: Awaited<ReturnType<typeof saveWeighIn>>
      try {
        done = await saveWeighIn(ctx, { weight: Number(typed.replace(',', '.')) })
      } catch (err) {
        if (err instanceof ActionError && err.code === 'out_of_range') return { text: err.message }
        throw err
      }
      const was = done.replaced === undefined ? '' : `, replacing ${one(done.replaced)}`
      const saved = `Saved ${one(done.saved.weight)} ${done.unit} for ${done.saved.date}${was}`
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
