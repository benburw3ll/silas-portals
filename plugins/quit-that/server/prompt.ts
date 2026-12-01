// A button's check-in (#512): quit-that.startCheckIn sends the check-in /quit sends as the
// quit-that.checkInPrompt alert, keyed by the habit's id, with the same decisions. A press logs
// through decide(), the code /quit's buttons use, so a check-in logs once whichever is pressed.
// - No fresh take: an alert's answer replaces its message without buttons, and an automation's
//   chain gets no AI.
// - The buttons carry the check-in's id ("wait-<id>", "had-<id>-p<product id>"), never a name;
//   the alert's key is the habit's id. Logs hold the habit's id and the alert's status.
import {
  ActionError,
  defineAlert,
  type AlertButton,
  type AlertStatus,
  type PluginContext,
} from '@silas/sdk'
import { randomBytes } from 'node:crypto'
import { active, checkedInOn, rememberLine } from './habits.ts'
import { checkInMessage, decide, decisions, offered } from './telegram.ts'

/** The shortest gap between two of one habit's button check-ins: a double press sends one. */
export const PROMPT_COOLDOWN_MS = 30_000
/**
 * A press: the decision, the check-in's id (twelve hex letters), and an old button's preset
 * index or a product's id (#1361), within a button id's 24 characters.
 */
const PRESS = /^(had|wait)-([0-9a-f]{12})(?:-(?:([0-4])|p(\d{1,6})))?$/
/** The highest product id a button id still holds. */
const MAX_BUTTON_PRODUCT = 999_999

export const checkInPrompt = defineAlert({
  name: 'quit-that.checkInPrompt',
  title: 'Button check-in',
  description:
    'Sent when a button press starts a habit’s check-in (the automation “A button starts a check-in”).',
  cooldownMs: PROMPT_COOLDOWN_MS,
  onButton: async ({ key, button }, ctx) => {
    const row = (await active(ctx)).find((h) => h.id === key)
    if (row === undefined) return { text: "That habit isn't tracked any more.", resolve: true }
    const m = PRESS.exec(button)
    if (m === null) return { text: "That button isn't one of this check-in's.", resolve: true }
    const [, verb, checkInId = '', index, productId] = m
    const kind = verb === 'had' ? 'had' : 'waited'
    const done = await decide(ctx, row, kind, checkInId, {
      ...(index === undefined ? {} : { index: Number(index) }),
      ...(productId === undefined ? {} : { productId: Number(productId) }),
    })
    return { text: done.text, resolve: true }
  },
})

/** The check-in's decisions as the alert's buttons, with /quit's products; no fresh take. */
const promptButtons = (
  checkInId: string,
  products: readonly { id: number; name: string }[],
): AlertButton[][] =>
  decisions(
    false,
    products.filter((p) => p.id <= MAX_BUTTON_PRODUCT),
  ).map((row) =>
    row.map((d) => ({
      text: d.text,
      id: `${d.verb}-${checkInId}${d.product === undefined ? '' : `-p${String(d.product)}`}`,
    })),
  )

/**
 * Sends one habit's check-in as the alert. One is open per habit: a check-in left unanswered is
 * closed first (its buttons still log once), and the cooldown keeps a double press to one message.
 */
export async function startButtonCheckIn(
  ctx: PluginContext,
  habitId: string,
): Promise<{ habitId: string; status: AlertStatus }> {
  const row = (await active(ctx)).find((h) => h.id === habitId)
  if (row === undefined) {
    throw new ActionError('unknown_habit', "That habit isn't tracked any more.", 404)
  }
  const { text, line } = await checkInMessage(ctx, row, {
    timeoutMs: 0,
    ai: false,
    remember: false,
  })
  await ctx.alerts.resolve(checkInPrompt, row.id)
  const checkInId = randomBytes(6).toString('hex')
  const status = await ctx.alerts.raise(checkInPrompt, row.id, {
    text,
    buttons: promptButtons(checkInId, await offered(ctx, row)),
  })
  // The inspiring line counts as shown only once the message went (#446).
  if (status === 'sent' && line !== null) await rememberLine(ctx, row, line)
  // A check-in the owner opened with a button resolves the habit's cue too (#514).
  if (status === 'sent') checkedInOn(ctx, row.id)
  ctx.log.info({ habit: row.id, status }, 'button check-in')
  return { habitId: row.id, status }
}
