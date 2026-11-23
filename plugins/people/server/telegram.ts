// People in Telegram (ADR-0014), answered by core without Silas, so it costs no AI.
// - /people: today's birthdays and the next three within 30 days, one line each.
// - /people <words>: up to five people the words find (match.ts, as people.find and the body's
//   search box find them), each with their circle and how the owner knows them.
// - /people add <name>, <how you know them>: adds one as the owner's own press; the part after
//   the first comma is how they know them.
// Nothing found says so in one line. Logs hold counts, never a name, a how-met or a note.
import { ActionError, defineCommand, type CommandReply, type PluginContext } from '@silas/sdk'
import { MAX_HOW_MET_CHARS, MAX_NAME_CHARS, MAX_QUERY_CHARS } from '../contract.ts'
import { inDaysLabel, nameWithAge, shortDay, upcomingBirthdays } from '../dates.ts'
import { matchPeople } from '../match.ts'
import { addPerson, loadNotes, loadPeople } from './store.ts'

/** /people looks this far ahead, and lists this many after today's. */
const SOON_DAYS = 30
const SOON_SHOWN = 3
/** The most people /people <words> answers. */
const HITS_SHOWN = 5

const ADD_HINT = 'Add someone like this: `/people add <name>, <how you know them>`'
const ADD = /^add(?:\s+|$)/i

/** /people: today's birthdays, then the next few, each on its own line. */
async function comingUp(ctx: PluginContext): Promise<CommandReply> {
  const everyone = await loadPeople(ctx)
  if (everyone.length === 0) return { text: `No one here yet. ${ADD_HINT}` }
  const coming = upcomingBirthdays(everyone, ctx.dayOf(), SOON_DAYS)
  const today = coming.filter((b) => b.inDays === 0)
  const next = coming.filter((b) => b.inDays > 0).slice(0, SOON_SHOWN)
  if (today.length === 0 && next.length === 0) {
    return { text: `No birthdays in the next ${String(SOON_DAYS)} days.` }
  }
  const lines = [
    ...today.map((b) => `🎂 Today, ${shortDay(b.on)}: ${nameWithAge(b)}`),
    ...next.map((b) => `${shortDay(b.on)}, ${inDaysLabel(b.inDays)}: ${nameWithAge(b)}`),
  ]
  ctx.log.info({ today: today.length, next: next.length }, 'birthdays listed')
  return { text: lines.join('\n') }
}

/** /people <words>: who the words find, best first. */
async function search(ctx: PluginContext, words: string): Promise<CommandReply> {
  const query = words.slice(0, MAX_QUERY_CHARS)
  const hits = matchPeople(await loadPeople(ctx), await loadNotes(ctx), query, {
    limit: HITS_SHOWN,
  })
  ctx.log.info({ hits: hits.length }, 'people searched')
  if (hits.length === 0) return { text: `No one matches "${query}".` }
  const lines = hits.map((h) =>
    [
      h.nickname === null ? h.name : `${h.name} (${h.nickname})`,
      h.circle,
      h.howMet,
      h.snippet === null ? null : `“${h.snippet}”`,
    ]
      .filter((part) => part !== null)
      .join(' · '),
  )
  return { text: lines.join('\n') }
}

/** /people add <name>, <how you know them>. */
async function quickAdd(ctx: PluginContext, rest: string): Promise<CommandReply> {
  const comma = rest.indexOf(',')
  const name = (comma < 0 ? rest : rest.slice(0, comma)).trim()
  const howMet = comma < 0 ? '' : rest.slice(comma + 1).trim()
  if (name === '') return { text: ADD_HINT }
  if (name.length > MAX_NAME_CHARS) {
    return { text: `A name is at most ${String(MAX_NAME_CHARS)} characters.` }
  }
  if (howMet.length > MAX_HOW_MET_CHARS) {
    return { text: `How you know them is at most ${String(MAX_HOW_MET_CHARS)} characters.` }
  }
  const person = await addPerson(ctx, howMet === '' ? { name } : { name, howMet }, 'telegram')
  return { text: `Added ${person.name}${person.howMet === null ? '' : ` · ${person.howMet}`}.` }
}

async function answering(work: () => Promise<CommandReply>): Promise<CommandReply> {
  try {
    return await work()
  } catch (err) {
    if (err instanceof ActionError) return { text: `⚠️ ${err.message}` }
    throw err
  }
}

export const peopleCommand = defineCommand({
  command: 'people',
  description:
    'People: birthdays coming up, /people <words> to find someone, /people add <name>, <how you know them>.',
  run: async (arg, ctx) =>
    await answering(async () => {
      const text = arg.trim()
      if (text === '') return await comingUp(ctx)
      if (ADD.test(text)) return await quickAdd(ctx, text.replace(ADD, ''))
      return await search(ctx, text)
    }),
})
