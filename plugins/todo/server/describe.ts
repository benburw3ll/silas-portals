// To-do's held writes in words (#1117): a shopping line, a note, an area, a room or a carried
// task by what the owner calls it, never by its id, so a waiting list reads as the change. Core
// shows a line alone when it says every word and number of the input; an id it can't say still
// shows beside it. Each hook only reads, and answers null when what it names is gone.
import type { PluginContext } from '@silas/sdk'
import { eq } from 'drizzle-orm'
import type { z } from 'zod'
import type { setArea } from '../contract.ts'
import { dailyTitleOf } from './daily-list.ts'
import { notes, shopping } from './schema.ts'
import { allRooms, findArea, findRoomIn, taskById } from './store.ts'

/** A note this long at most in a line; the whole note is the owner's to read in the portal. */
const NOTE_CHARS = 80

const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s)

/** A shopping line's name: by its id, else the name the call gave. */
async function lineName(
  ctx: PluginContext,
  { id, name }: { id?: string | undefined; name?: string | undefined },
): Promise<string | null> {
  if (id === undefined) return name?.trim() ?? null
  const [row] = await ctx.db
    .select({ name: shopping.name })
    .from(shopping)
    .where(eq(shopping.id, id))
  return row?.name ?? null
}

export const settleWords = {
  describe: async (
    { choice, ids }: { choice: 'keep' | 'backlog'; ids?: readonly string[] | undefined },
    ctx: PluginContext,
  ) => {
    let what = 'every carried task'
    if (ids !== undefined) {
      const titles = await Promise.all(ids.map(async (id) => (await taskById(ctx, id))?.title))
      const known = titles.filter((t) => t !== undefined)
      if (known.length === 0) return null
      what = known.join(', ')
    }
    return choice === 'keep' ? `Keep ${what} on today` : `Put ${what} in the Backlog`
  },
}

export const shopBoughtWords = {
  describe: async (
    input: { id?: string | undefined; name?: string | undefined; bought: boolean },
    ctx: PluginContext,
  ) => {
    const name = await lineName(ctx, input)
    if (name === null) return null
    return input.bought ? `Tick ${name} bought` : `Put ${name} back on the shopping list`
  },
}

export const shopRemoveWords = {
  describe: async (
    input: { id?: string | undefined; name?: string | undefined },
    ctx: PluginContext,
  ) => {
    const name = await lineName(ctx, input)
    return name === null ? null : `Take ${name} off the shopping list`
  },
}

export const dailyTickWords = {
  describe: async ({ item, done }: { item: string; done: boolean }, ctx: PluginContext) => {
    const title = await dailyTitleOf(ctx, item)
    if (title === null) return null
    return done ? `Tick ${title} done today` : `Untick ${title} for today`
  },
}

export const dailySetWords = {
  describe: async (
    { item, title }: { item?: string | undefined; title: string },
    ctx: PluginContext,
  ) => {
    if (item === undefined) return `Add ${title.trim()} to the Daily list`
    const old = await dailyTitleOf(ctx, item)
    return old === null ? null : `Rename ${old} to ${title.trim()} on the Daily list`
  },
}

export const dailyRemoveWords = {
  describe: async ({ item }: { item: string }, ctx: PluginContext) => {
    const title = await dailyTitleOf(ctx, item)
    return title === null ? null : `Take ${title} off the Daily list`
  },
}

export const forgetWords = {
  describe: async ({ id }: { id: string }, ctx: PluginContext) => {
    const [row] = await ctx.db.select({ text: notes.text }).from(notes).where(eq(notes.id, id))
    return row === undefined ? null : `Delete the note "${cut(row.text, NOTE_CHARS)}"`
  },
}

export const removeAreaWords = {
  describe: async ({ area }: { area: string }, ctx: PluginContext) => {
    const row = await findArea(ctx, area)
    return row === undefined ? null : `Delete the ${row.name} area`
  },
}

export const renameRoomWords = {
  describe: async ({ room, name }: { room: string; name: string }, ctx: PluginContext) => {
    const row = findRoomIn(await allRooms(ctx), room.trim())
    return row === undefined ? null : `Rename ${row.name} to ${name.trim()}`
  },
}

export const setAreaWords = {
  describe: async (
    { area, color, minutes, rename }: z.output<typeof setArea.input>,
    ctx: PluginContext,
  ) => {
    const row = await findArea(ctx, area)
    const parts: string[] = []
    if (rename !== undefined) parts.push(`rename it ${rename.trim()}`)
    if (color !== undefined) parts.push(`colour ${color}`)
    if (minutes === null) parts.push('the default block length')
    else if (minutes !== undefined) parts.push(`${String(minutes)} minute blocks`)
    const head = row === undefined ? `New area ${area.trim()}` : `Change the ${row.name} area`
    return parts.length === 0 ? head : `${head}: ${parts.join('; ')}`
  },
}
