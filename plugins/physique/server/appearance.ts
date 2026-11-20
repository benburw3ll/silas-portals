// The appearance check (#686): once a week, at a moment the owner can't predict but only inside
// hours they set, Physique asks through the door for a photo taken right then. A week's moment is
// drawn uniformly in what is left of its window, kept as a `drawn` row and never shown before it
// fires: no output, dashboard key, glance, daily line or log line names it. An ask that goes
// unanswered in its minutes, or gets Not now, is missed; the first miss of a week draws a second
// moment. Logs carry states and attempts only.
import { defineAlert, type PluginContext } from '@silas/sdk'
import { and, asc, eq, inArray } from 'drizzle-orm'
import { APPEARANCE_ANSWER_MINUTES, appearanceChecked, type AppearanceState } from '../contract.ts'
import { appearance } from './schema.ts'

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
/** A second moment after a miss is drawn at least this long after it, so it never comes at once. */
export const REDRAW_GAP_MINUTES = 60
/** Where answered photos are kept among Physique's files. */
export const APPEARANCE = 'appearance'

export type AppearanceRow = typeof appearance.$inferSelect

// ---------------------------------------------------------------------------------------------
// Time: the owner's days, weeks and clock, from their time zone.

const parts = (at: Date, timeZone: string) => {
  const p = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(at)
  const get = (t: string) => Number(p.find((x) => x.type === t)?.value ?? 0)
  return {
    y: get('year'),
    m: get('month'),
    d: get('day'),
    h: get('hour'),
    min: get('minute'),
    s: get('second'),
  }
}

/** How far the zone's clock is ahead of UTC at `at`, in ms. */
const offsetMs = (at: Date, timeZone: string): number => {
  const p = parts(at, timeZone)
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s) - Math.floor(at.getTime() / 1000) * 1000
}

/** "HH:MM" as minutes since midnight. */
export const minutesOf = (hhmm: string): number => {
  const [h = 0, m = 0] = hhmm.split(':').map(Number)
  return h * 60 + m
}

/** The moment the owner's clock reads `minutes` past midnight on `day` ("YYYY-MM-DD"). */
export function localMoment(day: string, minutes: number, timeZone: string): Date {
  const [y = 1970, m = 1, d = 1] = day.split('-').map(Number)
  const wall = Date.UTC(y, m - 1, d, 0, minutes)
  // Twice: the offset at the first guess may differ from the offset at the answer (DST).
  const first = wall - offsetMs(new Date(wall), timeZone)
  return new Date(wall - offsetMs(new Date(first), timeZone))
}

const dayNumber = (day: string): number => {
  const [y = 1970, m = 1, d = 1] = day.split('-').map(Number)
  return Date.UTC(y, m - 1, d)
}
const dayOfNumber = (n: number): string => new Date(n).toISOString().slice(0, 10)
/** 1 for Monday to 7 for Sunday. */
const isoWeekday = (day: string): number => ((new Date(dayNumber(day)).getUTCDay() + 6) % 7) + 1

/** The ISO week of a day, as "2026-W47": weeks run Monday to Sunday. */
export function isoWeek(day: string): string {
  const n = dayNumber(day)
  // The week's Thursday decides its year.
  const thursday = new Date(n + (4 - isoWeekday(day)) * DAY)
  const year = thursday.getUTCFullYear()
  const week = Math.floor((thursday.getTime() - Date.UTC(year, 0, 1)) / (7 * DAY)) + 1
  return `${String(year)}-W${String(week).padStart(2, '0')}`
}

/** The Monday that starts an ISO week ("2026-W48"). */
export function mondayOf(week: string): string {
  const [y = 1970, w = 1] = week.split('-W').map(Number)
  // 4 January is always in week 1.
  const jan4 = dayOfNumber(Date.UTC(y, 0, 4))
  return dayOfNumber(dayNumber(jan4) + ((w - 1) * 7 - (isoWeekday(jan4) - 1)) * DAY)
}

/** The days from `day` to its week's Sunday, `day` first. */
export function daysLeftInWeek(day: string): string[] {
  const n = dayNumber(day)
  return Array.from({ length: 8 - isoWeekday(day) }, (_, i) => dayOfNumber(n + i * DAY))
}

// ---------------------------------------------------------------------------------------------
// The owner's wants: the switch, the window and the minutes.

export interface AppearanceWindow {
  /** Minutes since midnight; `until` is after `from` on the same day. */
  from: number
  until: number
}

/** The window when the check is on and its hours make a window; null otherwise (no ask). */
export function windowOf(wants: Record<string, unknown>): AppearanceWindow | null {
  if (wants.appearanceCheck !== true) return null
  const { appearanceFrom: from, appearanceUntil: until } = wants
  if (typeof from !== 'string' || typeof until !== 'string') return null
  const w = { from: minutesOf(from), until: minutesOf(until) }
  return w.until > w.from ? w : null
}

/** How long an ask stays open, in minutes. */
export function answerMinutes(wants: Record<string, unknown>): number {
  const m = wants.appearanceAnswerMinutes
  return typeof m === 'number' && Number.isFinite(m) ? m : APPEARANCE_ANSWER_MINUTES
}

/**
 * A moment drawn uniformly in what is left of the week's windows, from `notBefore` on, to the
 * whole minute; null when nothing is left. `random` answers in [0, 1).
 */
export function drawMoment(
  notBefore: Date,
  today: string,
  w: AppearanceWindow,
  timeZone: string,
  random: () => number,
): Date | null {
  const spans: [number, number][] = []
  for (const day of daysLeftInWeek(today)) {
    // From the next whole minute, so the moment is never in the past.
    const start = Math.max(
      localMoment(day, w.from, timeZone).getTime(),
      Math.ceil(notBefore.getTime() / MINUTE) * MINUTE,
    )
    const end = localMoment(day, w.until, timeZone).getTime()
    if (end - start >= MINUTE) spans.push([start, end])
  }
  const total = spans.reduce((sum, [s, e]) => sum + (e - s), 0)
  if (total <= 0) return null
  let r = Math.min(Math.max(random(), 0), 0.999_999) * total
  for (const [s, e] of spans) {
    if (r < e - s) return new Date(s + Math.floor(r / MINUTE) * MINUTE)
    r -= e - s
  }
  const last = spans.at(-1)
  return last === undefined ? null : new Date(last[1] - MINUTE)
}

// ---------------------------------------------------------------------------------------------
// The ask, its answer and its misses.

export const ASK_TEXT = 'Appearance check: send a photo of yourself now, as you are.'
export const NOT_NOW = 'notnow'

/** The alert's key: ids only. */
export const askKey = (row: Pick<AppearanceRow, 'week' | 'attempt'>): string =>
  `appearance:${row.week}:${String(row.attempt)}`

const keyRow = /^appearance:(\d{4}-W\d{2}):([12])$/

export interface AppearanceDeps {
  /** In [0, 1): Math.random unless a test passes a seeded one. */
  random: () => number
  /** Whether the owner gave the current consent. */
  consented: (ctx: PluginContext) => Promise<boolean>
  /** Physique changed: physique.updated. */
  changed: (ctx: PluginContext) => void
}

export function appearanceCheck(deps: AppearanceDeps) {
  const iso = (d: Date) => d.toISOString()

  const told = (ctx: PluginContext, row: AppearanceRow, state: AppearanceState) => {
    if (state === 'drawn') return
    ctx.emit(appearanceChecked, {
      weekOf: mondayOf(row.week),
      attempt: row.attempt,
      state,
      askedAt: row.askedAt,
      answeredAt: row.answeredAt,
      at: iso(ctx.now()),
    })
    ctx.log.info({ state, attempt: row.attempt }, 'appearance check')
    deps.changed(ctx)
  }

  /** Sets a row's fields, only while it is still in `from`; the row as it now is, or null. */
  async function move(
    ctx: PluginContext,
    row: AppearanceRow,
    from: AppearanceState,
    set: Partial<typeof appearance.$inferInsert>,
  ): Promise<AppearanceRow | null> {
    const done = await ctx.db
      .update(appearance)
      .set(set)
      .where(and(eq(appearance.id, row.id), eq(appearance.state, from)))
      .returning()
    const next = done[0] ?? null
    if (next !== null && set.state !== undefined && set.state !== from) {
      told(ctx, next, set.state as AppearanceState)
    }
    return next
  }

  /**
   * Draws the week's moment for `attempt` on a new row, or marks the week `not_asked` when no
   * moment is left. `notBefore` keeps a second moment away from the miss that called for it.
   */
  async function drawRow(
    ctx: PluginContext,
    week: string,
    attempt: number,
    w: AppearanceWindow,
    notBefore: Date,
  ): Promise<void> {
    const now = ctx.now()
    const due = drawMoment(notBefore, ctx.dayOf(now), w, ctx.owner().timeZone, deps.random)
    const [row] = await ctx.db
      .insert(appearance)
      .values({
        week,
        attempt,
        dueAt: due === null ? null : iso(due),
        state: due === null ? 'not_asked' : 'drawn',
      })
      .returning()
    if (row === undefined) return
    if (due === null) told(ctx, row, 'not_asked')
    else ctx.log.info({ state: 'drawn', attempt }, 'appearance check')
  }

  /**
   * An ask that went unanswered, or got Not now: missed. On the week's first attempt a second
   * moment is drawn, at least REDRAW_GAP_MINUTES on; with none left the week stays missed.
   */
  async function miss(ctx: PluginContext, row: AppearanceRow): Promise<boolean> {
    const missed = await move(ctx, row, 'asked', { state: 'missed' })
    if (missed === null) return false
    await ctx.alerts.resolve(ask, askKey(row))
    if (row.attempt !== 1) return true
    const w = windowOf(await ctx.wants())
    // Still this week, still on, and still consented: else the week ends at its miss.
    if (w === null || row.week !== isoWeek(ctx.dayOf(ctx.now())) || !(await deps.consented(ctx))) {
      return true
    }
    const notBefore = new Date(ctx.now().getTime() + REDRAW_GAP_MINUTES * MINUTE)
    await drawRow(ctx, row.week, 2, w, notBefore)
    return true
  }

  const ask = defineAlert({
    name: 'physique.appearanceAsk',
    title: 'Appearance check',
    description:
      'Asks once a week, at a random moment inside the hours you set, for a photo taken right then. Switched on with the appearance check in Physique’s goals.',
    // The want is the switch; this only lets the owner silence the message itself.
    defaultOn: true,
    onButton: async ({ key, button }, ctx) => {
      const m = keyRow.exec(key)
      if (button !== NOT_NOW || m === null) return { text: 'That button no longer works.' }
      const [row] = await ctx.db
        .select()
        .from(appearance)
        .where(
          and(
            eq(appearance.week, m[1] ?? ''),
            eq(appearance.attempt, Number(m[2])),
            eq(appearance.state, 'asked'),
          ),
        )
      if (row === undefined || !(await miss(ctx, row))) {
        return { text: 'That appearance check is already closed.', resolve: true }
      }
      return {
        text:
          row.attempt === 1
            ? 'Not now. I’ll ask once more another time this week.'
            : 'Not now. This week’s appearance check is missed.',
        resolve: true,
      }
    },
  })

  /** The ask that is open now, if any: asked, and still inside its minutes. */
  async function openAsk(ctx: PluginContext): Promise<AppearanceRow | null> {
    const rows = await ctx.db.select().from(appearance).where(eq(appearance.state, 'asked'))
    if (rows.length === 0) return null
    const minutes = answerMinutes(await ctx.wants())
    const now = ctx.now().getTime()
    const open = rows.filter(
      (r) => r.askedAt !== null && now < Date.parse(r.askedAt) + minutes * MINUTE,
    )
    return open.at(-1) ?? null
  }

  /**
   * The job, every minute: closes an ask past its minutes, retires a past week's drawn row, draws
   * this week's moment, sends a due ask, and draws again when the moment's day window went by
   * unasked (the hub was off). Nothing is drawn or asked while the check is off, its window
   * unset, or the consent missing.
   */
  async function tick(ctx: PluginContext): Promise<void> {
    const now = ctx.now()
    const wants = await ctx.wants()
    const minutes = answerMinutes(wants)
    const live = await ctx.db
      .select()
      .from(appearance)
      .where(inArray(appearance.state, ['drawn', 'asked']))
      .orderBy(asc(appearance.id))
    for (const row of live) {
      if (row.state !== 'asked' || row.askedAt === null) continue
      if (now.getTime() >= Date.parse(row.askedAt) + minutes * MINUTE) await miss(ctx, row)
    }
    const today = ctx.dayOf(now)
    const week = isoWeek(today)
    for (const row of live) {
      if (row.state === 'drawn' && row.week !== week) {
        await move(ctx, row, 'drawn', { state: 'not_asked' })
      }
    }

    const w = windowOf(wants)
    if (w === null || !(await deps.consented(ctx))) return
    const rows = await ctx.db
      .select()
      .from(appearance)
      .where(eq(appearance.week, week))
      .orderBy(asc(appearance.attempt), asc(appearance.id))
    const last = rows.at(-1)
    if (last === undefined) {
      await drawRow(ctx, week, 1, w, now)
      return
    }
    if (last.state !== 'drawn' || last.dueAt === null) return
    const due = new Date(last.dueAt)
    if (now < due) return
    const tz = ctx.owner().timeZone
    const start = localMoment(today, w.from, tz)
    const end = localMoment(today, w.until, tz)
    if (now >= start && now < end) {
      await raise(ctx, last, minutes)
      return
    }
    // The moment's day window went by unasked (or the hours changed past it): draw again in
    // what is left of the week, or end the week unasked. Before today's window opens it waits.
    if (ctx.dayOf(due) === today && now < start) return
    const again = drawMoment(now, today, w, tz, deps.random)
    if (again === null) await move(ctx, last, 'drawn', { state: 'not_asked' })
    else await move(ctx, last, 'drawn', { dueAt: iso(again) })
  }

  /** Sends a due ask. Held for quiet hours, it is taken back at once: it never goes later. */
  async function raise(ctx: PluginContext, row: AppearanceRow, minutes: number): Promise<void> {
    const status = await ctx.alerts.raise(ask, askKey(row), {
      text: `${ASK_TEXT} You have ${String(minutes)} minutes.`,
      buttons: [[{ text: 'Not now', id: NOT_NOW }]],
    })
    if (status === 'sent') {
      await move(ctx, row, 'drawn', { state: 'asked', askedAt: iso(ctx.now()) })
      return
    }
    if (status === 'snoozed') await ctx.alerts.resolve(ask, askKey(row))
    ctx.log.info({ status, attempt: row.attempt }, 'appearance ask not sent')
  }

  /**
   * Takes an open ask's answer: the row becomes `answered` first, so a second photo can't take it
   * too, then the photo is stored and the alert resolved. Null when the ask had closed.
   */
  async function answer(
    ctx: PluginContext,
    id: number,
    store: () => Promise<string>,
  ): Promise<AppearanceRow | null> {
    const [row] = await ctx.db.select().from(appearance).where(eq(appearance.id, id))
    if (row?.state !== 'asked') return null
    const answeredAt = iso(ctx.now())
    const claimed = await ctx.db
      .update(appearance)
      .set({ state: 'answered', answeredAt })
      .where(and(eq(appearance.id, id), eq(appearance.state, 'asked')))
      .returning()
    if (claimed.length === 0) return null
    let photo: string
    try {
      photo = `${APPEARANCE}/${await store()}`
    } catch (err) {
      // Not kept: the ask stays open for another photo.
      await ctx.db
        .update(appearance)
        .set({ state: 'asked', answeredAt: null })
        .where(eq(appearance.id, id))
      throw err
    }
    const [done] = await ctx.db
      .update(appearance)
      .set({ photo })
      .where(eq(appearance.id, id))
      .returning()
    await ctx.alerts.resolve(ask, askKey(row))
    if (done !== undefined) told(ctx, done, 'answered')
    return done ?? null
  }

  return { ask, tick, openAsk, answer }
}
