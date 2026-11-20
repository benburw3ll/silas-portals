// Light themes (#938): the built-in ones (presets.ts) and the owner's own (`hue_themes`), and how a
// theme paints a room. A room's lights take it in the bridge's order: the colour lights its
// colours in turn, the lights that show only whites its white, and the rest only its brightness,
// all at its brightness. With no colours, every light takes the white. Unreachable lights are
// skipped. Logs carry room ids and counts only, never names.
import { ActionError, type PluginContext } from '@silas/sdk'
import { eq } from 'drizzle-orm'
import type { z } from 'zod'
import { Theme, type saveTheme } from '../contract.ts'
import { BUILT_IN_THEMES } from '../presets.ts'
import { kindOf, type Lights } from './model.ts'
import { miredsFor, xyFor } from './paint.ts'
import { themes as themesTable } from './schema.ts'
import { briOf, lightPut, reachableIn, type Put } from './send.ts'

/** A theme's own transition, in the bridge's tenths of a second. */
const THEME_TT = 4
/** The owner's own themes at most. */
const MAX_OWN = 50
const OWN = /^own-(\d{1,6})$/

type Row = typeof themesTable.$inferSelect

/** An own theme as stored, or null when it doesn't read. */
function themeOf(row: Row): Theme | null {
  const parsed = Theme.safeParse({ ...row, builtIn: false })
  return OWN.test(row.id) && parsed.success ? parsed.data : null
}

const numberOf = (id: string) => Number(OWN.exec(id)?.[1] ?? 0)

/** The writes that paint a theme on these lights, in their order. */
export function themePuts(theme: Theme, ids: readonly string[], lights: Lights): Put[] {
  const puts: Put[] = []
  let turn = 0
  for (const id of ids) {
    const l = lights[id]
    if (l === undefined || !reachableIn(lights, id)) continue
    const kind = kindOf(l)
    const body: Record<string, unknown> = { on: true, bri: briOf(theme.brightness) }
    const colour = theme.colors[turn % Math.max(1, theme.colors.length)]
    if (kind === 'color' && colour !== undefined) {
      body.xy = xyFor(colour, l)
      turn++
    } else if (kind !== 'dimmable') body.ct = miredsFor(theme.kelvin, l)
    puts.push(lightPut(id, { ...body, transitiontime: THEME_TT }))
  }
  return puts
}

export function createThemes() {
  async function own(ctx: PluginContext): Promise<Theme[]> {
    const rows = await ctx.db.select().from(themesTable)
    return rows
      .flatMap((r) => {
        const t = themeOf(r)
        if (t === null) ctx.log.warn({ theme: r.id }, "an own theme doesn't read: left out")
        return t === null ? [] : [t]
      })
      .sort((a, b) => numberOf(a.id) - numberOf(b.id))
  }

  /** A theme by id, built-in or own; null when there is none. */
  async function find(ctx: PluginContext, id: string): Promise<Theme | null> {
    const built = BUILT_IN_THEMES.find((t) => t.id === id)
    if (built !== undefined) return built
    if (!OWN.test(id)) return null
    const [row] = await ctx.db.select().from(themesTable).where(eq(themesTable.id, id))
    return row === undefined ? null : themeOf(row)
  }

  const isBuiltIn = (id: string) => BUILT_IN_THEMES.some((t) => t.id === id)

  return {
    find,

    /** The built-in themes, then the owner's in the order they were made. */
    list: async (ctx: PluginContext) => ({ themes: [...BUILT_IN_THEMES, ...(await own(ctx))] }),

    save: async (input: z.output<typeof saveTheme.input>, ctx: PluginContext) => {
      const values = {
        name: input.name,
        colors: [...input.colors],
        kelvin: input.kelvin,
        brightness: input.brightness,
        updatedAt: ctx.now().toISOString(),
      }
      if (input.id !== undefined) {
        if (isBuiltIn(input.id)) {
          throw new ActionError(
            'built_in',
            "A built-in theme can't be changed: save it as a new one instead.",
            409,
          )
        }
        const changed = OWN.test(input.id)
          ? await ctx.db
              .update(themesTable)
              .set(values)
              .where(eq(themesTable.id, input.id))
              .returning()
          : []
        const theme = changed[0] === undefined ? null : themeOf(changed[0])
        if (theme === null) throw new ActionError('unknown_theme', 'There is no such theme.', 404)
        ctx.log.info({ theme: theme.id }, 'theme changed')
        return { theme }
      }
      // A new one takes the next number; two saves at once can't take the same one.
      for (let attempt = 0; attempt < 3; attempt++) {
        const ids = (await ctx.db.select({ id: themesTable.id }).from(themesTable)).map((r) => r.id)
        if (ids.length >= MAX_OWN) {
          throw new ActionError(
            'too_many',
            `There are ${String(MAX_OWN)} themes of your own already: delete one first.`,
            409,
          )
        }
        const id = `own-${String(Math.max(0, ...ids.map(numberOf)) + 1)}`
        const [row] = await ctx.db
          .insert(themesTable)
          .values({ id, ...values })
          .onConflictDoNothing()
          .returning()
        const theme = row === undefined ? null : themeOf(row)
        if (theme !== null) {
          ctx.log.info({ theme: id }, 'theme saved')
          return { theme }
        }
      }
      throw new ActionError('busy', "The theme couldn't be saved just now: try again.", 409)
    },

    remove: async (id: string, ctx: PluginContext) => {
      if (isBuiltIn(id)) {
        throw new ActionError('built_in', "A built-in theme can't be deleted.", 409)
      }
      const gone = await ctx.db
        .delete(themesTable)
        .where(eq(themesTable.id, id))
        .returning({ id: themesTable.id })
      if (gone.length > 0) ctx.log.info({ theme: id }, 'theme deleted')
      return { deleted: gone.length > 0 }
    },
  }
}

export type Themes = ReturnType<typeof createThemes>
