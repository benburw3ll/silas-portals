// Quit That logs what the owner had as a product (#1360): "Product A, 500 ml", "two of them".
// - A known product in a known size logs at once: arithmetic, no AI.
// - A known product in a size not seen before is scaled from its dose per unit and waits for the
//   owner's OK as a lookup `found`, with the quit-that.confirmDose alert (Log it, Change, Cancel).
// - A product the habit doesn't know is queued for the web lookup (#1363, ADR-0083). Nothing is
//   logged or saved for it before the owner's OK.
// The alert's buttons and quit-that.settleDose are one function, settle(), whose first write is a
// guarded status change: a second press, or a press racing a typed answer, logs nothing more.
// A waiting dose nobody answers expires after LOOKUP_EXPIRES_HOURS. Logs carry habit, product and
// lookup ids, counts and statuses, never a product's name, a figure or a source.
import { ActionError, defineAlert, type AlertButton, type PluginContext } from '@silas/sdk'
import { and, asc, eq, inArray, lt } from 'drizzle-orm'
import type { z } from 'zod'
import {
  LOOKUP_EXPIRES_HOURS,
  MAX_SIZES,
  type DashboardWaiting,
  type logDose,
  type LookupStatus,
  type SettleResult,
  type settleDose,
  type Waiting,
} from '../contract.ts'
import { perDay, toThousandth as fig } from '../shared.ts'
import {
  active,
  changed,
  habitsByIds,
  logUses,
  resolve,
  statusOf,
  whenOf,
  type HabitRow,
} from './habits.ts'
import { normalize, tidyName } from './names.ts'
import {
  addProductTo,
  checkTaken,
  concentrationOf,
  defaultSize,
  doseAt,
  findProduct,
  productsOf,
  type ProductRow,
} from './products.ts'
import { lookups, products, WAITING, type SizeRow } from './schema.ts'
import { keepUnpriced } from './timeline.ts'
import { massFactor } from './units.ts'

export type LookupRow = typeof lookups.$inferSelect
type Status = z.output<typeof LookupStatus>
type DoseAnswer = z.input<typeof logDose.output>
type SettleOut = z.input<typeof SettleResult>

/** The most a dose of one may be, as an amount logged may. */
const MAX_DOSE = 100_000
/** The longest product name a lookup keeps, as a product's. */
const MAX_NAME = 40

/** "750 ml", "session (0.1 g)", or nothing with no size. */
export function sizeWords(size: number | null, unit: string | null, name: string | null): string {
  const n = size === null ? '' : `${fig(size)}${unit === null ? '' : ` ${unit}`}`
  if (name === null) return n
  return n === '' ? name : `${name} (${n})`
}

/** "160 mg", or the number alone for a habit with no unit. */
export const doseWords = (dose: number, unit: string | null): string =>
  `${fig(dose)}${unit === null ? '' : ` ${unit}`}`

type Sized = Pick<LookupRow, 'size' | 'sizeUnit' | 'sizeName'>
/** A waiting dose's size in words; nothing for one with no size said (queued as "1 piece"). */
const sizeOf = (l: Sized): string =>
  l.size === 1 && l.sizeUnit === 'piece' && l.sizeName === null
    ? ''
    : sizeWords(l.size, l.sizeUnit, l.sizeName)

/** A product's name and size as a message says them: "Product A 750 ml", "Product A". */
const named = (l: Sized & Pick<LookupRow, 'name'>): string => `${l.name} ${sizeOf(l)}`.trim()

/** What a figure is asked for: "one 750 ml", or "one". */
const oneOf = (l: Sized): string => `one ${sizeOf({ ...l, sizeName: null })}`.trim()

/** The confirm alert's buttons, keyed by the lookup's id; Log it only with a figure. */
export function confirmButtons(id: number, withLog: boolean): AlertButton[][] {
  const key = String(id)
  return [
    [
      ...(withLog ? [{ text: '✅ Log it', id: `log-${key}` }] : []),
      { text: '✏ Change', id: `change-${key}` },
      { text: '✖ Cancel', id: `cancel-${key}` },
    ],
  ]
}

/** The message for a known product in a new size, scaled: "**Product A 750 ml**: 240 mg …". */
export function scaledText(l: LookupRow, unit: string | null): string {
  const from =
    l.scaledFrom === null ? '' : ` (scaled from ${sizeWords(l.scaledFrom, l.sizeUnit, null)})`
  return `**${named(l)}**: ${doseWords(l.dose ?? 0, unit)}${from}. Log it?`
}

/** What the owner is asked for after ✏ Change. */
function changeText(l: LookupRow, row: HabitRow): string {
  const one = oneOf(l)
  const unit = row.amountUnit === null ? '' : `, in ${row.amountUnit}`
  return row.byPotency
    ? `Reply with its potency in %, or the right figure for ${one}${unit}.`
    : `Reply with the right figure for ${one}${unit}.`
}

/** "log-12": the verb and the lookup's id. */
const PRESS = /^(log|change|cancel|again)-(\d{1,12})$/

export const confirmDose = defineAlert({
  name: 'quit-that.confirmDose',
  title: 'Confirm a dose',
  description:
    "Sent when a dose waits for the owner's OK before it is logged: a new size scaled, or a figure looked up.",
  onButton: async ({ key, button }, ctx) => {
    const m = PRESS.exec(button)
    if (m?.[2] !== key) {
      return { text: "That button isn't one of this message's.", resolve: true }
    }
    const id = Number(key)
    try {
      if (m[1] === 'change') {
        const l = await lookupOf(ctx, id)
        const row = (await habitsByIds(ctx, [l.habitId]))[0]
        if (row === undefined || !isWaiting(l.status)) {
          return { text: answeredText(l.status), resolve: true }
        }
        // The owner's figure comes back as a reply: Silas settles it with settleDose.
        return { text: changeText(l, row) }
      }
      // Core holds this alert for the press, so the answer ends it (`resolve`), as the check-in
      // alert's does: a resolve of its own here would wait for the press until it timed out.
      const answer = m[1] === 'log' || m[1] === 'again' ? m[1] : 'cancel'
      const done = await settle(ctx, id, { answer }, { pressed: true })
      return { text: done.message, resolve: true }
    } catch (err) {
      if (!(err instanceof ActionError)) throw err
      return { text: err.message }
    }
  },
})

const isWaiting = (s: Status): boolean => (WAITING as readonly string[]).includes(s)

/** What a press or a typed answer to a dose no longer waiting says. */
function answeredText(status: Status): string {
  if (status === 'expired') return 'That one expired: nothing was logged.'
  if (status === 'cancelled') return 'That one was cancelled: nothing was logged.'
  return 'That one was answered already.'
}

async function lookupOf(ctx: PluginContext, id: number): Promise<LookupRow> {
  const [l] = await ctx.db.select().from(lookups).where(eq(lookups.id, id))
  if (l === undefined) throw new ActionError('unknown_lookup', 'No dose waits under that id.', 404)
  return l
}

/**
 * Moves a waiting dose from one of `from` to `to`, in one guarded statement: true only for the
 * one call that moved it, so two presses, or a press and a typed answer, settle it once.
 */
export async function claim(
  ctx: PluginContext,
  id: number,
  from: readonly Status[],
  to: Status,
): Promise<boolean> {
  const won = await ctx.db
    .update(lookups)
    .set({ status: to, settledAt: ctx.now().toISOString() })
    .where(and(eq(lookups.id, id), inArray(lookups.status, [...from])))
    .returning({ id: lookups.id })
  return won.length > 0
}

/** A size the owner named: one of the product's, or a name the habit's products already use. */
function sizeNamed(
  product: ProductRow,
  siblings: readonly ProductRow[],
  name: string,
): SizeRow | undefined {
  const key = normalize(name)
  const own = product.sizes.find((s) => s.name !== null && normalize(s.name) === key)
  if (own !== undefined) return own
  const unit = normalize(product.sizeUnit)
  for (const p of siblings) {
    if (normalize(p.sizeUnit) !== unit) continue
    const s = p.sizes.find((x) => x.name !== null && normalize(x.name) === key)
    if (s !== undefined) return { size: s.size, name: s.name, dose: null }
  }
  return undefined
}

/** The most a size may be, as an amount logged may. */
const MAX_SIZE = 100_000
/** A number, with or without a unit after it: "12", "12 oz", "12oz", "0.5 g", "1,000". */
const SIZE_TEXT = /^\s*(\d{1,3}(?:,\d{3})+|\d*\.?\d+)\s*([^\d\s.,][^\d]{0,19})?\s*$/u

/**
 * A size said as text that is a number ("12 oz") is that number and its unit; null for text
 * that isn't one, which is a size's name ("session"). A number out of range is refused.
 */
export function sizeFromText(text: string): { size: number; unit: string | null } | null {
  const m = SIZE_TEXT.exec(text)
  if (m === null) return null
  const size = Number((m[1] ?? '').replace(/,/g, ''))
  if (!(size > 0 && size <= MAX_SIZE)) {
    throw new ActionError('bad_size', `A size must be above 0 and at most ${String(MAX_SIZE)}.`)
  }
  const unit = tidyName(m[2] ?? '')
  return { size, unit: unit === '' ? null : unit }
}

/**
 * The size logDose was given (#1363): text that is a number becomes it, its unit filling
 * `sizeUnit` when none was given; two units that disagree are refused. A name stays a name.
 */
function sizeSaid(
  size: number | string | undefined,
  sizeUnit: string | undefined,
): { size?: number | string; sizeUnit?: string } {
  const unit = sizeUnit === undefined ? {} : { sizeUnit }
  if (typeof size !== 'string') return { ...(size === undefined ? {} : { size }), ...unit }
  const parsed = sizeFromText(size)
  if (parsed === null) return { size, ...unit }
  if (
    parsed.unit !== null &&
    sizeUnit !== undefined &&
    normalize(parsed.unit) !== normalize(sizeUnit)
  ) {
    throw new ActionError(
      'size_unit',
      `"${size.trim()}" and "${sizeUnit}" are two units: give one.`,
    )
  }
  const filled = sizeUnit ?? parsed.unit
  return { size: parsed.size, ...(filled === null ? {} : { sizeUnit: filled }) }
}

/** A size settleDose was given: a number, or text that is one ("12 oz"); never a name. */
function sizeGiven(size: number | string): { size: number; unit: string | null } {
  if (typeof size === 'number') return { size, unit: null }
  const parsed = sizeFromText(size)
  if (parsed === null) {
    throw new ActionError('bad_size', `"${size.trim()}" isn't a size: give a number, such as 12.`)
  }
  return parsed
}

/** A dose of one, checked as an amount logged is. */
function checkDose(dose: number): number {
  if (!(dose > 0 && dose <= MAX_DOSE)) {
    throw new ActionError('bad_dose', `A dose must be above 0 and at most ${String(MAX_DOSE)}.`)
  }
  return dose
}

/** The day after a log, as logDose and settleDose answer it. */
async function dayAfter(ctx: PluginContext, row: HabitRow) {
  const s = await statusOf(ctx, row)
  return {
    habitId: row.id,
    count: s.count,
    amount: s.amount,
    total: s.total,
    limit: s.plan.limit,
    verdict: s.verdict,
  }
}

/**
 * quit-that.logDose: logs a known product at once, asks for the OK on a new size, or queues a
 * lookup for a product the habit doesn't know.
 */
export async function logDoseFor(
  ctx: PluginContext,
  said: z.output<typeof logDose.input>,
): Promise<DoseAnswer> {
  const input = { ...said, ...sizeSaid(said.size, said.sizeUnit) }
  const uses = input.uses ?? 1
  const at = whenOf(ctx, input.at)
  const habit = input.habit === undefined ? undefined : await resolve(ctx, input.habit)
  const product = await findProduct(ctx, input.product, habit?.id)
  if (product === undefined) {
    if (habit === undefined) {
      const names = (await active(ctx)).map((h) => h.name)
      throw new ActionError(
        'habit_needed',
        `"${input.product.trim()}" isn't a known product: say which habit it counts toward. Yours: ${names.join(', ')}.`,
      )
    }
    return await queueLookup(ctx, habit, { ...input, uses, at })
  }
  const row = habit ?? (await active(ctx)).find((h) => h.id === product.habitId)
  if (row === undefined)
    throw new ActionError('unknown_habit', "That product's habit isn't tracked.", 404)
  const unit = row.amountUnit

  // The size: the default, one of the product's (by number or name), or a name the habit uses.
  let size: SizeRow
  if (input.size === undefined) size = defaultSize(product)
  else if (typeof input.size === 'string') {
    const found = sizeNamed(product, await productsOf(ctx, [row.id]), input.size)
    if (found === undefined) {
      const known = product.sizes.flatMap((s) => (s.name === null ? [] : [s.name]))
      throw new ActionError(
        'unknown_size',
        `${product.name} has no size called "${input.size.trim()}"${known.length === 0 ? '' : `: its sizes are ${known.join(', ')}`}. Give the size as a number in ${product.sizeUnit}.`,
      )
    }
    size = found
  } else {
    if (input.sizeUnit !== undefined && normalize(input.sizeUnit) !== normalize(product.sizeUnit)) {
      throw new ActionError(
        'size_unit',
        `${product.name} is sized in ${product.sizeUnit}: give the size in ${product.sizeUnit}.`,
      )
    }
    const n = input.size
    size = product.sizes.find((s) => s.size === n) ?? { size: n, name: null, dose: null }
  }
  const dose = checkDose(doseAt(product, size.size, unit))
  const known = product.sizes.some((s) => s.size === size.size)
  // A potency in mass units figures any size by arithmetic; another new size waits for the OK.
  const computes = product.potencyPercent !== null && massFactor(product.sizeUnit, unit) !== null
  if (known || computes) {
    const entryIds = await logUses(ctx, row, {
      at,
      productId: product.id,
      method: product.name,
      size: size.size,
      dose,
      uses,
    })
    return {
      status: 'logged',
      ...(await dayAfter(ctx, row)),
      productId: product.id,
      product: product.name,
      size: size.size,
      sizeUnit: product.sizeUnit,
      sizeName: size.name,
      dose,
      uses,
      entryIds,
      at: at.toISOString(),
    }
  }

  const scaledFrom = defaultSize(product).size
  const [l] = await ctx.db
    .insert(lookups)
    .values({
      habitId: row.id,
      productId: product.id,
      name: product.name,
      size: size.size,
      sizeName: size.name,
      sizeUnit: product.sizeUnit,
      uses,
      at: at.toISOString(),
      day: ctx.dayOf(at),
      status: 'found',
      scaled: true,
      scaledFrom,
      dose,
      concentration: concentrationOf(product, unit),
      createdAt: ctx.now().toISOString(),
    })
    .returning()
  if (l === undefined) throw new Error('the insert returned no row')
  const sent = await ctx.alerts.raise(confirmDose, String(l.id), {
    text: scaledText(l, unit),
    buttons: confirmButtons(l.id, true),
  })
  ctx.log.info({ habit: row.id, product: product.id, lookup: l.id, alert: sent }, 'new size waits')
  changed(ctx, row.id)
  return {
    status: 'confirm',
    habitId: row.id,
    lookupId: l.id,
    product: product.name,
    size: size.size,
    sizeUnit: product.sizeUnit,
    dose,
    scaledFrom,
    uses,
  }
}

/**
 * A product the habit doesn't know: a lookup queued for the job (#1363), nothing logged. One
 * already queued or running for the same name is answered again rather than looked up twice.
 */
async function queueLookup(
  ctx: PluginContext,
  row: HabitRow,
  input: {
    product: string
    size?: number | string | undefined
    sizeUnit?: string | undefined
    uses: number
    at: Date
  },
): Promise<DoseAnswer> {
  const name = tidyName(input.product)
  if (normalize(name) === '' || name.length > MAX_NAME) {
    throw new ActionError('bad_name', `A product's name is 1 to ${String(MAX_NAME)} characters.`)
  }
  await checkTaken(ctx, new Set([normalize(name)]), null)
  let size: number | null = null
  let sizeName: string | null = null
  let sizeUnit = input.sizeUnit === undefined ? null : tidyName(input.sizeUnit)
  if (typeof input.size === 'number') {
    if (sizeUnit === null || sizeUnit === '') {
      throw new ActionError('size_unit', 'Say the unit of that size too, such as ml or g.')
    }
    size = input.size
  } else if (typeof input.size === 'string') {
    // A size name the habit's products already use ("session") gives its size and unit.
    const key = normalize(input.size)
    for (const p of await productsOf(ctx, [row.id])) {
      const s = p.sizes.find((x) => x.name !== null && normalize(x.name) === key)
      if (s === undefined) continue
      size = s.size
      sizeName = s.name
      sizeUnit = p.sizeUnit
      break
    }
    sizeName ??= tidyName(input.size)
  } else if (!row.byPotency) {
    // No size said: one of it, so the figure looked up is the dose of one (#1363). A potency
    // product's serving comes from the owner instead, asked with the figure.
    size = 1
    sizeUnit ??= 'piece'
  }
  // Every use is its own lookup, with its own size, uses and time, so none is lost (#1366).
  const [queued] = await ctx.db
    .insert(lookups)
    .values({
      habitId: row.id,
      productId: null,
      name,
      size,
      sizeName,
      sizeUnit,
      uses: input.uses,
      at: input.at.toISOString(),
      day: ctx.dayOf(input.at),
      status: 'queued',
      createdAt: ctx.now().toISOString(),
    })
    .returning()
  if (queued === undefined) throw new Error('the insert returned no row')
  ctx.log.info({ habit: row.id, lookup: queued.id }, 'lookup queued')
  changed(ctx, row.id)
  // One of this name already answered: its figure is copied now, with no AI call; one still
  // looking leaves this queued for the job, which copies it once that one is answered.
  const answered = answeredSibling(await waitingRows(ctx, row.id), queued)
  const l =
    answered === undefined ? queued : ((await copyInto(ctx, queued, answered, row)) ?? queued)
  if (l.status === 'found' && l.size !== null && l.sizeUnit !== null && l.dose !== null) {
    return {
      status: 'confirm',
      habitId: row.id,
      lookupId: l.id,
      product: l.name,
      size: l.size,
      sizeUnit: l.sizeUnit,
      dose: l.dose,
      scaledFrom: null,
      uses: l.uses,
    }
  }
  return {
    status: 'looking',
    habitId: row.id,
    lookupId: l.id,
    product: l.name,
    size: l.size,
    sizeUnit: l.sizeUnit,
    uses: l.uses,
  }
}

/** The other waiting lookups of `l`'s new product, by name, in the same habit. */
export const siblingsOf = (waiting: readonly LookupRow[], l: LookupRow): LookupRow[] =>
  waiting.filter(
    (s) => s.id !== l.id && s.productId === null && normalize(s.name) === normalize(l.name),
  )

/**
 * The latest sibling with its answer in: found, or failed in a run that began after `l` was said.
 * An older failure answers nothing: a product the owner names again is looked up again.
 */
export const answeredSibling = (
  waiting: readonly LookupRow[],
  l: LookupRow,
): LookupRow | undefined =>
  siblingsOf(waiting, l)
    .filter(
      (s) =>
        s.status === 'found' ||
        (s.status === 'failed' && s.startedAt !== null && s.startedAt >= l.createdAt),
    )
    .at(-1)

/**
 * Queues a failed lookup again at the owner's ask, with every other failed one of its product, so
 * one run answers them all. Guarded on `failed`; the ids it queued.
 */
async function lookAgain(ctx: PluginContext, l: LookupRow): Promise<number[]> {
  const same = siblingsOf(await waitingRows(ctx, l.habitId), l).map((s) => s.id)
  const queued = await ctx.db
    .update(lookups)
    .set({ status: 'queued', reason: null, startedAt: null })
    .where(and(inArray(lookups.id, [l.id, ...same]), eq(lookups.status, 'failed')))
    .returning({ id: lookups.id })
  return queued.map((q) => q.id)
}

/**
 * Settles a queued lookup from an answered one of the same product, with no AI call: the same
 * figure and source, its dose refigured for this size, and its own alert. Guarded on `queued`;
 * the row when it won.
 */
export async function copyInto(
  ctx: PluginContext,
  l: LookupRow,
  from: LookupRow,
  row: HabitRow,
): Promise<LookupRow | null> {
  const figures = {
    concentration: from.concentration,
    potencyPercent: from.potencyPercent,
    effects: from.effects,
    sourceTitle: from.sourceTitle,
    sourceUrl: from.sourceUrl,
    sourceYear: from.sourceYear,
    reason: from.reason,
  }
  const dose =
    l.size === from.size && l.sizeUnit === from.sizeUnit
      ? from.dose
      : lookupDose({ ...l, ...figures, dose: null }, row.amountUnit)
  const [won] = await ctx.db
    .update(lookups)
    .set({ ...figures, status: from.status, dose, usd: 0 })
    .where(and(eq(lookups.id, l.id), eq(lookups.status, 'queued')))
    .returning()
  if (won === undefined) return null
  ctx.log.info(
    { habit: row.id, lookup: won.id, from: from.id, status: won.status },
    'lookup copied',
  )
  await tellLookup(ctx, won, row)
  return won
}

/**
 * Settles a queued lookup whose product the habit has saved since (another lookup of it was
 * logged): that product at this size waits for the OK, scaled as a new size is when the product
 * hasn't that size. No AI call. Guarded on `queued`; the row when it won.
 */
export async function knownInto(
  ctx: PluginContext,
  l: LookupRow,
  product: ProductRow,
  row: HabitRow,
): Promise<LookupRow | null> {
  const unit = row.amountUnit
  const size = l.size ?? defaultSize(product).size
  const computes = product.potencyPercent !== null && massFactor(product.sizeUnit, unit) !== null
  const known = product.sizes.some((s) => s.size === size) || computes
  const [won] = await ctx.db
    .update(lookups)
    .set({
      productId: product.id,
      size,
      sizeUnit: product.sizeUnit,
      status: 'found',
      scaled: !known,
      scaledFrom: known ? null : defaultSize(product).size,
      dose: doseAt(product, size, unit),
      concentration: concentrationOf(product, unit),
      usd: 0,
    })
    .where(and(eq(lookups.id, l.id), eq(lookups.status, 'queued')))
    .returning()
  if (won === undefined) return null
  await ctx.alerts.resolve(confirmDose, String(won.id))
  const sent = await ctx.alerts.raise(confirmDose, String(won.id), {
    text: scaledText(won, unit),
    buttons: confirmButtons(won.id, true),
  })
  ctx.log.info({ habit: row.id, product: product.id, lookup: won.id, alert: sent }, 'lookup known')
  changed(ctx, row.id)
  return won
}

/** What a waiting dose's figure gives for its size, in the habit's unit; null without one. */
export function lookupDose(l: LookupRow, unit: string | null): number | null {
  if (l.dose !== null) return l.dose
  if (l.size === null) return null
  if (l.potencyPercent !== null) {
    const factor = massFactor(l.sizeUnit, unit)
    return factor === null ? null : l.size * (l.potencyPercent / 100) * factor
  }
  return l.concentration === null ? null : l.size * l.concentration
}

/**
 * Answers a waiting dose, for the alert's buttons and quit-that.settleDose alike. "cancel" logs
 * nothing; "log" logs it once, with the figure found or the owner's own (basis `owner`), saves a
 * known product's new size or a new product, and ends the alert. The first write is the guarded
 * status change: whoever loses it changes nothing. A button press (`pressed`) leaves the alert to
 * its answer: core holds the alert while the press runs.
 */
export async function settle(
  ctx: PluginContext,
  id: number,
  input: Omit<z.output<typeof settleDose.input>, 'lookup'>,
  opts: { pressed?: boolean } = {},
): Promise<SettleOut> {
  const endAlert = async () => {
    if (opts.pressed !== true) await ctx.alerts.resolve(confirmDose, String(id))
  }
  const l = await lookupOf(ctx, id)
  const row = (await habitsByIds(ctx, [l.habitId]))[0]
  if (row === undefined) throw new ActionError('unknown_habit', "That dose's habit is gone.", 404)
  const unit = row.amountUnit
  const base = {
    lookupId: l.id,
    product: l.name,
    size: l.size,
    sizeUnit: l.sizeUnit,
    dose: lookupDose(l, unit),
    entryIds: [] as number[],
  }
  const unchanged = async (message: string): Promise<SettleOut> => ({
    ...(await dayAfter(ctx, row)),
    ...base,
    outcome: 'unchanged',
    message,
  })
  if (!isWaiting(l.status)) return await unchanged(answeredText(l.status))

  if (input.answer === 'cancel') {
    if (!(await claim(ctx, l.id, WAITING, 'cancelled'))) {
      return await unchanged(answeredText((await lookupOf(ctx, l.id)).status))
    }
    await endAlert()
    ctx.log.info({ habit: row.id, lookup: l.id }, 'dose cancelled')
    changed(ctx, row.id)
    return {
      ...(await dayAfter(ctx, row)),
      ...base,
      outcome: 'cancelled',
      message: 'Cancelled: nothing logged.',
    }
  }

  if (input.answer === 'again') {
    const queued = await lookAgain(ctx, l)
    if (!queued.includes(l.id)) {
      return await unchanged(
        l.status === 'queued' || l.status === 'running'
          ? `Already looking ${l.name} up.`
          : "That one isn't a lookup that failed.",
      )
    }
    // The others' alerts end when their new answer is told: a press can't end them here.
    await endAlert()
    ctx.log.info({ habit: row.id, lookup: l.id, queued: queued.length }, 'lookup queued again')
    changed(ctx, row.id)
    return {
      ...(await dayAfter(ctx, row)),
      ...base,
      outcome: 'looking',
      message: `Looking ${l.name} up again.`,
    }
  }

  const own = input.dose !== undefined || input.potencyPercent !== undefined
  if (input.dose !== undefined && input.potencyPercent !== undefined) {
    throw new ActionError('bad_figures', 'Give a dose or a potency, not both.')
  }
  // A size given as text with its unit ("12 oz") is that number; its unit must be the dose's.
  const given = input.size === undefined ? undefined : sizeGiven(input.size)
  if (
    given?.unit != null &&
    l.sizeUnit !== null &&
    normalize(given.unit) !== normalize(l.sizeUnit)
  ) {
    throw new ActionError(
      'size_unit',
      `${l.name} is sized in ${l.sizeUnit}: give the size in ${l.sizeUnit}.`,
    )
  }
  const size = given?.size ?? l.size
  if (!own && l.status !== 'found') {
    throw new ActionError(
      'figure_needed',
      `No figure was found for ${named(l)}: give the dose for one${unit === null ? '' : `, in ${unit}`}.`,
    )
  }
  // A new product the habit has saved since (another lookup of it answered first) is logged
  // against that product at this size, the size added as a confirm adds it; any other name
  // another habit or product holds is refused before anything moves.
  let target = l.sizeUnit === null && given?.unit != null ? { ...l, sizeUnit: given.unit } : l
  if (l.productId === null) {
    const key = normalize(l.name)
    const saved = (await productsOf(ctx, [row.id])).find((p) => normalize(p.name) === key)
    if (saved === undefined) await checkTaken(ctx, new Set([key]), null)
    else target = { ...target, productId: saved.id }
  }
  // Only the call that moves it from waiting logs; the figure is the owner's or the one found.
  if (!(await claim(ctx, l.id, own ? WAITING : ['found'], 'logged'))) {
    return await unchanged(answeredText((await lookupOf(ctx, l.id)).status))
  }
  try {
    const logged = await logSettled(ctx, row, target, {
      size,
      dose: input.dose,
      potency: input.potencyPercent,
    })
    await endAlert()
    ctx.log.info({ habit: row.id, lookup: l.id, uses: logged.entryIds.length, own }, 'dose logged')
    return {
      ...(await dayAfter(ctx, row)),
      ...base,
      ...logged,
      outcome: 'logged',
      message: `Logged ${named({ name: logged.product, size: logged.size, sizeUnit: l.sizeUnit, sizeName: null })}: ${doseWords(logged.dose, unit)}${l.uses > 1 ? ` × ${String(l.uses)}` : ''}.`,
    }
  } catch (err) {
    // Nothing logged: the dose waits again, as it was.
    await ctx.db
      .update(lookups)
      .set({ status: l.status, settledAt: null })
      .where(eq(lookups.id, l.id))
    throw err
  }
}

/** Saves what a "log" answer saves (a size, or a new product) and logs the uses. */
async function logSettled(
  ctx: PluginContext,
  row: HabitRow,
  l: LookupRow,
  given: { size: number | null; dose: number | undefined; potency: number | undefined },
): Promise<{ product: string; size: number | null; dose: number; entryIds: number[] }> {
  const unit = row.amountUnit
  const at = new Date(l.at)
  if (l.productId === null) {
    // A new product: the owner's figure, or the one found with its source.
    if (given.size === null) {
      throw new ActionError(
        'size_needed',
        `Say the size had${l.sizeUnit === null ? '' : `, in ${l.sizeUnit}`}, to log ${l.name}.`,
      )
    }
    const own = given.dose !== undefined || given.potency !== undefined
    const figure = own
      ? given.dose !== undefined
        ? { dose: given.dose }
        : { potencyPercent: given.potency }
      : l.potencyPercent !== null
        ? { potencyPercent: l.potencyPercent }
        : { dose: checkDose(lookupDose(l, unit) ?? 0) }
    const p = await addProductTo(
      ctx,
      row,
      {
        name: l.name,
        sizeUnit: l.sizeUnit ?? 'piece',
        sizes: [{ size: given.size, name: l.sizeName }],
        effects: own ? null : l.effects,
        ...figure,
      },
      own
        ? { basis: 'owner' }
        : { basis: 'sourced', title: l.sourceTitle, url: l.sourceUrl, year: l.sourceYear },
    )
    const dose = checkDose(doseAt(p, given.size, unit))
    const entryIds = await logUses(ctx, row, {
      at,
      productId: p.id,
      method: p.name,
      size: given.size,
      dose,
      uses: l.uses,
    })
    return { product: p.name, size: given.size, dose, entryIds }
  }

  // A known product: its new size saved, with the owner's figure as the size's own dose.
  const [p] = await ctx.db.select().from(products).where(eq(products.id, l.productId))
  if (p === undefined) throw new ActionError('unknown_product', 'That product is gone.', 404)
  const size = given.size ?? defaultSize(p).size
  let next: ProductRow = p
  if (given.potency !== undefined) {
    const factor = massFactor(p.sizeUnit, unit)
    if (factor === null) {
      throw new ActionError(
        'potency_needs_mass',
        "A potency needs sizes in a mass unit (mcg, mg, g or kg) and the habit's unit in one too.",
      )
    }
    next = {
      ...next,
      potencyPercent: given.potency,
      concentration: (given.potency / 100) * factor,
      basis: 'owner',
    }
  }
  const known = next.sizes.some((s) => s.size === size)
  const ownDose = given.dose ?? null
  if (!known && next.sizes.length < MAX_SIZES) {
    next = { ...next, sizes: [...next.sizes, { size, name: l.sizeName, dose: ownDose }] }
  } else if (known && ownDose !== null) {
    next = {
      ...next,
      sizes: next.sizes.map((s) => (s.size === size ? { ...s, dose: ownDose } : s)),
    }
  }
  if (ownDose !== null) next = { ...next, basis: 'owner' }
  const dose = checkDose(ownDose ?? doseAt(next, size, unit))
  const entryIds = await logUses(
    ctx,
    row,
    { at, productId: p.id, method: p.name, size, dose, uses: l.uses },
    [
      ctx.db
        .update(products)
        .set({
          sizes: next.sizes,
          potencyPercent: next.potencyPercent,
          concentration: next.concentration,
          basis: next.basis,
          updatedAt: ctx.now().toISOString(),
        })
        .where(eq(products.id, p.id)),
    ],
  )
  // A new potency, or a new dose for a size it had, may move the default dose that prices each
  // use logged without an amount, on the shared timeline too (#105).
  if (given.potency !== undefined || (known && ownDose !== null)) await keepUnpriced(ctx, row.id)
  return { product: p.name, size, dose, entryIds }
}

/** The doses of a habit that wait for the owner (#1360), oldest first, as quit-that.habits lists them. */
export async function waitingOf(
  ctx: PluginContext,
  row: Pick<HabitRow, 'id' | 'amountUnit'>,
): Promise<z.input<typeof Waiting>[]> {
  const rows = await waitingRows(ctx, row.id)
  return rows.map((l) => ({
    id: l.id,
    product: l.name,
    size: l.size,
    sizeUnit: l.sizeUnit,
    uses: l.uses,
    dose: lookupDose(l, row.amountUnit),
    status: l.status,
  }))
}

/**
 * A habit's waiting doses as the card shows them (#1365): the figure, the source's site (the
 * link's host, never a name the model wrote) and link, why one failed, and whether it was scaled.
 * Only for the dashboard, which is no Claude tool.
 */
export async function waitingForCard(
  ctx: PluginContext,
  row: Pick<HabitRow, 'id' | 'amountUnit'>,
): Promise<z.input<typeof DashboardWaiting>[]> {
  return (await waitingRows(ctx, row.id)).map((l) => ({
    id: l.id,
    product: l.name,
    size: l.size,
    sizeUnit: l.sizeUnit,
    sizeName: l.sizeName,
    at: l.at,
    uses: l.uses,
    dose: lookupDose(l, row.amountUnit),
    potencyPercent: l.potencyPercent,
    source: l.sourceUrl === null ? null : { site: new URL(l.sourceUrl).hostname, url: l.sourceUrl },
    status: l.status,
    reason: l.reason,
    scaled: l.scaled,
    scaledFrom: l.scaledFrom,
  }))
}

/** A habit's waiting doses, oldest first. */
export async function waitingRows(ctx: PluginContext, habitId: string): Promise<LookupRow[]> {
  return await ctx.db
    .select()
    .from(lookups)
    .where(and(eq(lookups.habitId, habitId), inArray(lookups.status, [...WAITING])))
    .orderBy(asc(lookups.createdAt), asc(lookups.id))
}

/**
 * Expires every dose that waited LOOKUP_EXPIRES_HOURS with no answer, in one guarded statement,
 * and ends its alert. Nothing is logged for it. Answers how many expired.
 */
export async function expireLookups(ctx: PluginContext): Promise<number> {
  const cutoff = new Date(ctx.now().getTime() - LOOKUP_EXPIRES_HOURS * 3_600_000).toISOString()
  const gone = await ctx.db
    .update(lookups)
    .set({ status: 'expired', settledAt: ctx.now().toISOString() })
    .where(and(inArray(lookups.status, [...WAITING]), lt(lookups.createdAt, cutoff)))
    .returning({ id: lookups.id, habitId: lookups.habitId })
  for (const l of gone) await ctx.alerts.resolve(confirmDose, String(l.id))
  if (gone.length > 0) {
    ctx.log.info({ expired: gone.length }, 'waiting doses expired')
    for (const habitId of new Set(gone.map((l) => l.habitId))) changed(ctx, habitId)
  }
  return gone.length
}

/** Why a lookup failed, as its `reason` keeps it. */
export const REASONS = ['not_found', 'bad_reply', 'caps', 'blocked', 'stopped'] as const
export type Reason = (typeof REASONS)[number]

/** "Couldn't find a figure …: why." */
const WHY: Readonly<Record<Reason, string>> = {
  not_found: 'no source found',
  bad_reply: "the answer couldn't be used",
  caps: 'the AI budget has no room for it now',
  blocked: "the AI can't be asked for it",
  stopped: 'the lookup stopped before it finished',
}

/** A link on its own line, kept plain under core's Markdown. */
const plainLink = (url: string): string => url.replace(/\*/g, '%2A').replace(/`/g, '%60')

/**
 * Whether a waiting dose can't be logged until the owner says its size: a new product had at a
 * size name no product of the habit uses. Its alert asks for the size and offers no Log it.
 */
const sizeNeeded = (l: Pick<LookupRow, 'size' | 'productId'>): boolean =>
  l.size === null && l.productId === null

/** "Reply with the size you had, in ml, to log it." */
const askSize = (l: Pick<LookupRow, 'sizeUnit'>): string =>
  `Reply with the size you had${l.sizeUnit === null ? '' : `, in ${l.sizeUnit}`}, to log it.`

/** The alert for a figure found: the figure, the source's host and year, the link on its own line. */
export function foundText(l: LookupRow, unit: string | null): string {
  const host = l.sourceUrl === null ? null : new URL(l.sourceUrl).hostname
  const year = l.sourceYear === null ? '' : `, ${String(l.sourceYear)}`
  const from = host === null ? 'no source could be checked' : `source: ${host}${year}`
  const link = l.sourceUrl === null ? [] : [plainLink(l.sourceUrl)]
  if (l.potencyPercent !== null) {
    const dose = lookupDose(l, unit)
    const serving =
      l.size === null || dose === null
        ? `. ${askSize(l)}`
        : `; ${l.sizeName === null ? '' : `a ${l.sizeName} of `}${sizeWords(l.size, l.sizeUnit, null)} is ${doseWords(dose, unit)}. Log it?`
    return [`**${l.name}**: ${perDay(l.potencyPercent)} % (${from})${serving}`, ...link].join('\n')
  }
  const ask = sizeNeeded(l) ? askSize(l) : 'Log it?'
  return [`**${named(l)}**: ${doseWords(l.dose ?? 0, unit)} (${from}). ${ask}`, ...link].join('\n')
}

/** The alert for a lookup that failed: why, and the owner's own figure offered. */
export function failedText(l: LookupRow, row: Pick<HabitRow, 'amountUnit' | 'byPotency'>): string {
  const why =
    WHY[
      (REASONS as readonly string[]).includes(l.reason ?? '') ? (l.reason as Reason) : 'bad_reply'
    ]
  const one = oneOf(l)
  const unit = row.amountUnit ?? 'figure'
  const ask = row.byPotency
    ? `Reply with its potency in %, or the ${unit} for ${one}, to log it.`
    : `Reply with the ${unit} for ${one} to log it.`
  return `Couldn't find a figure for ${named(l)}: ${why}. ${ask}`
}

/** The alert's buttons: Log it only with a figure and a size to log; a failed one looks again. */
function buttonsOf(l: LookupRow, unit: string | null): AlertButton[][] {
  if (l.status === 'failed') {
    const key = String(l.id)
    return [
      [
        { text: '🔍 Look again', id: `again-${key}` },
        { text: '✖ Cancel', id: `cancel-${key}` },
      ],
    ]
  }
  return confirmButtons(l.id, lookupDose(l, unit) !== null && !sizeNeeded(l))
}

/**
 * Raises a lookup's alert, keyed by its id, with the confirm's buttons (#1363). One looked up again
 * may still have its failure's alert open, which would keep this one from going: it ends first.
 */
export async function tellLookup(ctx: PluginContext, l: LookupRow, row: HabitRow): Promise<void> {
  const text = l.status === 'failed' ? failedText(l, row) : foundText(l, row.amountUnit)
  await ctx.alerts.resolve(confirmDose, String(l.id))
  const sent = await ctx.alerts.raise(confirmDose, String(l.id), {
    text,
    buttons: buttonsOf(l, row.amountUnit),
  })
  ctx.log.info({ lookup: l.id, status: l.status, alert: sent }, 'lookup told')
  changed(ctx, row.id)
}
