// People on the server: its actions, events and Telegram command. Everything comes from ctx:
// ctx.now(), ctx.owner(), ctx.dayOf(), ctx.emit(), ctx.db and ctx.log. AI only for gift ideas
// (gifts.ts), from notes' text alone. Logs hold ids and counts, never a name, a how-met, a note or
// a detail.
// - store.ts keeps the rows: people, circles and notes, and the shapes the contract answers.
// - telegram.ts is /people. Days, ages and the daily line come from ../dates.ts, and every
//   search from ../match.ts, which the widget shares.
import {
  ActionError,
  definePlugin,
  implement,
  READY,
  type PluginContext,
  type PortalStatus,
} from '@silas/sdk'
import {
  add,
  added,
  circles,
  find,
  get,
  list,
  note,
  noted,
  remove,
  removeCircle,
  removeNote,
  setCircle,
  upcoming,
  update,
  updated,
} from '../contract.ts'
import { dailyLine, upcomingBirthdays } from '../dates.ts'
import { manifest } from '../manifest.ts'
import { matchPeople } from '../match.ts'
import { removeDetailAction, setDetailAction } from './details.ts'
import { birthdayGiftsJob, giftIdeasAction } from './gifts.ts'
import { glance } from './glance.ts'
import { importAction } from './import.ts'
import { birthdayTexts, met, nudgeText } from './remind.ts'
import {
  addNote,
  addPerson,
  circleRows,
  deleteCircle,
  deleteNote,
  findCircle,
  loadCard,
  loadCircles,
  loadNotes,
  loadPeople,
  noteCount,
  noteRow,
  personRow,
  personTerms,
  removePerson,
  saveCircle,
  updatePerson,
} from './store.ts'
import { peopleCommand } from './telegram.ts'

/** Nothing to connect: the portal is ready on an empty home (#206). */
const portalStatus = (): PortalStatus => READY

/** People added from a widget's or Silas's action (the bot's and an import say so). */
const ACTION_SOURCE = 'widget'

/** The longest note shown beside a call that waits for the owner's OK. */
const DESCRIBE_NOTE_CHARS = 80

/**
 * What a call that names a person by id would change, in one line (#992): their name, so a call
 * that waits for the owner's OK reads as the person and not as an id. Null when they are gone.
 */
const personName = async (ctx: PluginContext, id: string) =>
  (await personRow(ctx, id))?.name ?? null

const cut = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`)

export default definePlugin({
  manifest,
  // Birthday today, else the next within 30 days: from the people not archived (dates.ts). The
  // birthday texts' `met` and their text at send time (#1006) are remind.ts's.
  knows: { dailyLine: async (day, ctx) => dailyLine(await loadPeople(ctx), day), met, nudgeText },
  status: portalStatus,
  glance,
  actions: [
    // Reads
    implement(find, async ({ query, archived }, ctx) => ({
      hits: matchPeople(await loadPeople(ctx, { archived }), await loadNotes(ctx), query, {
        archived,
      }),
    })),
    implement(upcoming, async ({ days }, ctx) => {
      const today = ctx.dayOf()
      return {
        today,
        birthdays: upcomingBirthdays(await loadPeople(ctx), today, days),
        texts: await birthdayTexts(ctx),
      }
    }),
    implement(get, async ({ id }, ctx) => await loadCard(ctx, id), {
      describe: async ({ id }, ctx) => await personName(ctx, id),
    }),
    implement(list, async ({ circle, archived }, ctx) => {
      let circleId: string | undefined
      if (circle !== undefined) {
        const found = await findCircle(ctx, circle)
        if (found === undefined) {
          throw new ActionError(
            'unknown_circle',
            'No circle by that name. List the circles with people_circles first.',
            404,
          )
        }
        circleId = found.id
      }
      return {
        people: await loadPeople(ctx, { archived, circleId }),
        today: ctx.dayOf(),
        at: ctx.now().toISOString(),
      }
    }),
    implement(circles, async (_input, ctx) => await loadCircles(ctx)),

    // People
    implement(add, async (input, ctx) => await addPerson(ctx, input, ACTION_SOURCE)),
    importAction,
    implement(update, async ({ id, ...patch }, ctx) => await updatePerson(ctx, id, patch), {
      describe: async ({ id }, ctx) => await personName(ctx, id),
    }),
    implement(remove, async ({ id }, ctx) => await removePerson(ctx, id), {
      describe: async ({ id }, ctx) => {
        const name = await personName(ctx, id)
        if (name === null) return null
        const n = await noteCount(ctx, id)
        return n === 0 ? name : `${name}, with ${String(n)} ${n === 1 ? 'note' : 'notes'}`
      },
    }),

    // Notes
    implement(note, async ({ personId, text }, ctx) => await addNote(ctx, personId, text, 'note'), {
      describe: async ({ personId }, ctx) => await personName(ctx, personId),
    }),
    implement(removeNote, async ({ noteId }, ctx) => ({ removed: await deleteNote(ctx, noteId) }), {
      describe: async ({ noteId }, ctx) => {
        const row = await noteRow(ctx, noteId)
        if (row === undefined) return null
        const name = await personName(ctx, row.personId)
        const text = `"${cut(row.text, DESCRIBE_NOTE_CHARS)}"`
        return name === null ? text : `${name}: ${text}`
      },
    }),

    // Details (#1126) and gift ideas (#1125)
    setDetailAction,
    removeDetailAction,
    giftIdeasAction,

    // Circles
    implement(setCircle, async (input, ctx) => await saveCircle(ctx, input), {
      // A rename by the circle's name, never its id (#1117); a new one is all in its input.
      describe: async ({ id, name }, ctx) => {
        if (id === undefined) return `New circle ${name.trim()}`
        const was = (await circleRows(ctx)).find((c) => c.id === id)?.name
        return was === undefined ? null : `Rename the ${was} circle to ${name.trim()}`
      },
    }),
    implement(removeCircle, async ({ id }, ctx) => ({ removed: await deleteCircle(ctx, id) }), {
      describe: async ({ id }, ctx) =>
        (await circleRows(ctx)).find((c) => c.id === id)?.name ?? null,
    }),
  ],
  // The evening before a birthday text, its gift ideas (#1127): nudgeText may not call AI.
  jobs: [birthdayGiftsJob],
  events: [updated, added, noted],
  commands: [peopleCommand],
  // A message naming one of the owner's people or circles gets People's tools (#140); core asks
  // again after people.updated.
  terms: async (ctx) => await personTerms(ctx),
  migrations: new URL('../migrations/', import.meta.url),
})
