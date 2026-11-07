// /automations in Telegram (#159): each automation's switch, title and last run, with one button
// that switches it. No AI. Only the title, the switch and the last outcome reach the chat: never
// a param's value, a summary, a payload or a run's details. Whether one can be switched on is
// core's to say (the engine refuses with the reason); this only shows it.
import { MAX_BUTTON_DATA_BYTES } from '@silas/sdk'
import { AutomationError } from '../automations/checks.ts'
import type { AutomationPatch, AutomationView } from '../automations/engine.ts'
import { CORE_CALLBACK, esc, type Reply } from './format.ts'

/** What /automations needs from the engine. */
export interface AutomationsDoor {
  list(): Promise<AutomationView[]>
  edit(id: string, patch: AutomationPatch): Promise<AutomationView>
}

/** The most automations one reply lists. */
export const MAX_LISTED = 20

const HUB = "Open the hub's Automations page to set it up."
const USAGE = 'Usage: /automations, or /automations on|off &lt;number&gt;'

/** A button's data: the command with the automation's short number, well within 64 bytes. */
export const switchData = (n: number, on: boolean): string =>
  `${CORE_CALLBACK}/automations ${on ? 'on' : 'off'} ${String(n)}`

const when = (iso: string, timeZone: string): string =>
  new Intl.DateTimeFormat('en-US', { timeZone, dateStyle: 'medium', timeStyle: 'short' }).format(
    new Date(iso),
  )

type Outcome = NonNullable<AutomationView['lastRun']>['outcome']
const OUTCOME: Record<Outcome, string> = {
  done: 'done',
  failed: 'failed',
  loop: 'stopped: loop',
  timeout: 'timed out',
}

const utf8 = new TextEncoder()
const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

function list(views: AutomationView[], timeZone: string, lead?: string): Reply {
  if (views.length === 0) {
    return { text: `${lead === undefined ? '' : `${lead}\n`}No automations yet.` }
  }
  const shown = views.slice(0, MAX_LISTED)
  const lines = shown.map((a) => {
    const last =
      a.lastRun === null
        ? 'not run yet'
        : `last run ${when(a.lastRun.at, timeZone)}, ${OUTCOME[a.lastRun.outcome]}`
    return `${a.on ? '✅' : '⏸'} ${String(a.n)}. ${esc(a.title)} · ${last}`
  })
  const more = views.length - shown.length
  if (more > 0) lines.push(`…and ${String(more)} more in the hub.`)
  const buttons = shown.map((a) => [
    {
      text: `${a.on ? '⏸ Off' : '✅ On'}: ${clip(a.title, 28)}`,
      callback_data: switchData(a.n, !a.on),
    },
  ])
  for (const [b] of buttons) {
    // Telegram refuses a whole message whose button data is over 64 bytes; a number never is.
    if (b !== undefined && utf8.encode(b.callback_data).length > MAX_BUTTON_DATA_BYTES) {
      throw new Error('automation button data is over 64 bytes')
    }
  }
  const head = lead === undefined ? '<b>Automations</b>' : `${lead}\n\n<b>Automations</b>`
  return { text: [head, ...lines].join('\n'), buttons }
}

/** /automations [on|off <n>]: the list, or a switch and then the list. */
export async function automationsReply(
  door: AutomationsDoor,
  arg: string,
  timeZone: string,
): Promise<Reply> {
  const words = arg.trim().toLowerCase()
  if (words === '') return list(await door.list(), timeZone)
  const m = /^(on|off)\s+(\d{1,10})$/.exec(words)
  if (m === null) return { text: USAGE }
  const on = m[1] === 'on'
  const n = Number(m[2])
  const views = await door.list()
  const a = views.find((v) => v.n === n)
  if (a === undefined) return { text: `No automation ${String(n)}. /automations lists them.` }
  if (a.on === on) return list(views, timeZone, `${esc(a.title)} is already ${on ? 'on' : 'off'}.`)
  // The engine is the one place that refuses a switch on (#159): the hub's PATCH gets the same.
  try {
    await door.edit(a.id, { on })
  } catch (err) {
    if (err instanceof AutomationError) {
      return { text: `⏸ ${esc(a.title)} stays off: ${esc(err.problems[0] ?? '')} ${HUB}` }
    }
    throw err
  }
  const said = on ? `✅ ${esc(a.title)} is on.` : `⏸ ${esc(a.title)} is off.`
  return list(await door.list(), timeZone, said)
}
