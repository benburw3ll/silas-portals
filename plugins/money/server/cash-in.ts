// Cash in from Telegram (ADR-0014, ADR-0096), answered by core without the assistant, so it costs
// no AI.
// - A message that is only a dollar amount ("$250", "$1,200.50") is claimed as "/cashin 250" and
//   added to the owner's money site for today. Any other word in it, and it goes to Silas.
// - "/cashin" alone lists the last ones sent.
// - The reply's buttons: "/cashin undo <id>" takes it back, "/cashin retry <id>" sends one the
//   site didn't take again, under the same id, so it never counts twice.
// Logs carry the outcome, never an amount.
import { defineCommand, uuidv7, type CommandReply, type PluginContext } from '@silas/sdk'
import { and, desc, eq, gt, isNull } from 'drizzle-orm'
import { claimedAmount, dollars, MAX_CENTS, typedCents } from '../amount.ts'
import { cashAdded, updated } from '../contract.ts'
import { cashIn } from './schema.ts'
import {
  addOnSite,
  connection,
  SETUP_STEP,
  undoOnSite,
  type Connection,
  type Fetch,
  type Outcome,
} from './site.ts'

type Row = typeof cashIn.$inferSelect

const USAGE = 'Send only the amount, like $250 or $250.50.'
const LISTED = 5
/** After this, a cut-off amount is left as it is, and the same amount is a new one. */
const CUT_UNTIL_MS = 86_400_000
const GONE = "I don't have that one any more. Check your money site."
/** Why an amount isn't on the site, for the reply. */
const WHY: Record<Exclude<Outcome, 'ok' | 'missing'>, string> = {
  refused: 'your money site refused the stored connection',
  rejected: "your money site didn't accept it",
  unreachable: "I couldn't hear back from your money site",
}
const STATE_WORDS: Record<Row['state'], string> = {
  sent: '',
  waiting: ', not confirmed',
  undone: ', undone',
}

const undoButton = (id: string) => ({ text: 'Undo', command: `/cashin undo ${id}` })
const retryButton = (id: string) => ({ text: 'Try again', command: `/cashin retry ${id}` })

async function setState(
  ctx: PluginContext,
  id: string,
  state: Row['state'],
  problem: Row['problem'],
): Promise<void> {
  const at = ctx.now().toISOString()
  await ctx.db.update(cashIn).set({ state, problem, updatedAt: at }).where(eq(cashIn.id, id))
  ctx.emit(updated, { at })
}

/** Sends a kept row to the site, and says what became of it. */
async function send(
  ctx: PluginContext,
  http: Fetch,
  to: Connection,
  row: Pick<Row, 'id' | 'amountCents' | 'day'>,
): Promise<CommandReply> {
  const { id, day } = row
  const outcome = await addOnSite(ctx, http, to, { id, amount: row.amountCents, date: day })
  ctx.log.info({ id, outcome }, 'cash in sent')
  if (outcome === 'ok') {
    await setState(ctx, id, 'sent', null)
    ctx.emit(cashAdded, { id, day, at: ctx.now().toISOString() })
    const when = day === ctx.dayOf() ? 'today' : day
    return {
      text: `💵 Cash in: **${dollars(row.amountCents)}**, added for ${when}.`,
      buttons: [[undoButton(id)]],
    }
  }
  const problem = outcome === 'missing' ? 'unreachable' : outcome
  await setState(ctx, id, 'waiting', problem)
  // No answer is not a no: the site may have it, so a second message could count it twice.
  const state = problem === 'unreachable' ? 'may not be added' : "isn't added yet"
  return {
    text: `⚠️ **${dollars(row.amountCents)}** ${state}: ${WHY[problem]}. Press Try again, which can't count it twice, instead of sending it again.`,
    buttons: [[retryButton(id), undoButton(id)]],
  }
}

/**
 * The ids this process is sending to the site now, each from before its row is kept or sent again
 * until its call ends. A waiting row with no problem whose id isn't here was cut off by a stop.
 */
const inFlight = new Set<string>()

/** Runs `work` with `id` in flight; the id is let go however it ends. */
async function flying<T>(id: string, work: () => Promise<T>): Promise<T> {
  inFlight.add(id)
  try {
    return await work()
  } finally {
    inFlight.delete(id)
  }
}

/**
 * The same amount, kept but never answered: core stopped in the middle of the call (a call that
 * ends always leaves `sent` or a problem), whatever its age within the day. Core then offers the
 * message again (#202), and that must finish the one the site may already have, not add a second.
 * One this process is still sending is no cut-off: the same amount then is a second one. The row
 * found is put in flight before anything else runs, so two messages never both take it.
 */
async function cutOff(ctx: PluginContext, cents: number): Promise<Row | undefined> {
  const since = new Date(ctx.now().getTime() - CUT_UNTIL_MS).toISOString()
  const rows = await ctx.db
    .select()
    .from(cashIn)
    .where(
      and(
        eq(cashIn.state, 'waiting'),
        isNull(cashIn.problem),
        eq(cashIn.amountCents, cents),
        gt(cashIn.createdAt, since),
      ),
    )
    .orderBy(desc(cashIn.id))
  const row = rows.find((r) => !inFlight.has(r.id))
  if (row !== undefined) inFlight.add(row.id)
  return row
}

async function add(ctx: PluginContext, http: Fetch, cents: number): Promise<CommandReply> {
  const to = await connection(ctx)
  if (to === null) return { text: `⚠️ Nothing added. ${SETUP_STEP}` }
  const cut = await cutOff(ctx, cents)
  if (cut !== undefined) {
    const reply = await flying(cut.id, () => send(ctx, http, to, cut))
    const note =
      'This is the one a restart cut off, not a second one. If you meant two, send it again.'
    return { ...reply, text: `${reply.text}\n${note}` }
  }
  const at = ctx.now().toISOString()
  const row = { id: uuidv7(ctx.now()), amountCents: cents, day: ctx.dayOf() }
  return await flying(row.id, async () => {
    await ctx.db.insert(cashIn).values({
      ...row,
      currency: 'USD',
      state: 'waiting',
      createdAt: at,
      updatedAt: at,
    })
    return await send(ctx, http, to, row)
  })
}

/** "/cashin undo <id>" and "/cashin retry <id>": the buttons, each safe to press twice. */
async function press(
  ctx: PluginContext,
  http: Fetch,
  verb: 'undo' | 'retry',
  id: string,
): Promise<CommandReply> {
  const [row] = await ctx.db.select().from(cashIn).where(eq(cashIn.id, id))
  if (row === undefined) return { text: GONE }
  const sum = `**${dollars(row.amountCents)}**`
  if (row.state === 'undone') {
    return { text: `${sum} was undone already. Send it again to add it.` }
  }
  if (verb === 'retry' && row.state === 'sent') {
    return { text: `${sum} is added already.`, buttons: [[undoButton(id)]] }
  }
  const to = await connection(ctx)
  if (to === null) return { text: `⚠️ Nothing changed. ${SETUP_STEP}` }
  if (verb === 'retry') return await flying(id, () => send(ctx, http, to, row))
  const outcome = await undoOnSite(ctx, http, to, id)
  ctx.log.info({ id, outcome }, 'cash in undone')
  // Missing: it never arrived, or is gone from the site; either way it isn't counted.
  if (outcome === 'ok' || outcome === 'missing') {
    await setState(ctx, id, 'undone', null)
    return { text: `↩️ Undone: ${sum} is off your money site.` }
  }
  return {
    text: `⚠️ ${sum} isn't undone: ${WHY[outcome]}. Try it again in a moment.`,
    buttons: [[undoButton(id)]],
  }
}

/** "/cashin" alone: the last few, newest first, and how to send one. */
async function last(ctx: PluginContext): Promise<CommandReply> {
  const rows = await ctx.db.select().from(cashIn).orderBy(desc(cashIn.id)).limit(LISTED)
  if (rows.length === 0) return { text: `No cash in sent yet. ${USAGE}` }
  const lines = rows.map((r) => `- ${r.day}: ${dollars(r.amountCents)}${STATE_WORDS[r.state]}`)
  const waiting = rows.filter((r) => r.state === 'waiting')
  return {
    text: ['💵 **Cash in, the last sent**', ...lines].join('\n'),
    buttons: waiting.map((r) => [
      { ...retryButton(r.id), text: `Try ${dollars(r.amountCents)} again` },
    ]),
  }
}

const PRESS = /^(undo|retry)\s+([0-9a-f-]{36})$/i

export function cashInCommand(http: Fetch) {
  return defineCommand({
    command: 'cashin',
    description: 'Add cash in: send only a dollar amount, like $250, or /cashin 250',
    claim: claimedAmount,
    run: async (arg, ctx) => {
      if (arg.trim() === '') return await last(ctx)
      const pressed = PRESS.exec(arg.trim())
      if (pressed?.[1] !== undefined && pressed[2] !== undefined) {
        const verb = pressed[1].toLowerCase() === 'undo' ? 'undo' : 'retry'
        return await press(ctx, http, verb, pressed[2].toLowerCase())
      }
      const cents = typedCents(arg)
      if (cents === null || cents === 0) return { text: `Nothing added. ${USAGE}` }
      if (cents > MAX_CENTS) {
        return {
          text: `Nothing added: one message can add at most ${dollars(MAX_CENTS)}.`,
        }
      }
      return await add(ctx, http, cents)
    },
  })
}
