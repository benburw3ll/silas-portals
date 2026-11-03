// Telegram's state in `settings` (owner "telegram"): whether core runs the bot, the one chat it
// answers, and the offset of the next update to fetch, saved after every batch so a restart
// neither loses nor repeats one. The mode is off until `cli telegram enable` (ADR-0011).
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import type { Db } from '../db/client.ts'
import { settings } from '../db/schema/core.ts'

export const TELEGRAM_MODES = ['off', 'on'] as const
export type TelegramMode = (typeof TELEGRAM_MODES)[number]

const State = z.object({
  mode: z.enum(TELEGRAM_MODES).catch('off'),
  /** The only chat core answers; captured from the first private /start while none is set. */
  chatId: z.number().nullable().catch(null),
  offset: z.int().min(0).catch(0),
})
export type TelegramState = z.output<typeof State>

const ROW = { owner: 'telegram', key: 'state' } as const

export class TelegramStore {
  readonly #db: Db

  constructor(db: Db) {
    this.#db = db
  }

  async get(): Promise<TelegramState> {
    const [row] = await this.#db.orm
      .select({ value: settings.value })
      .from(settings)
      .where(and(eq(settings.owner, ROW.owner), eq(settings.key, ROW.key)))
    return State.parse(row?.value ?? {})
  }

  async update(patch: Partial<TelegramState>, at = new Date()): Promise<TelegramState> {
    const value = State.parse({ ...(await this.get()), ...patch })
    const updatedAt = at.toISOString()
    await this.#db.orm
      .insert(settings)
      .values({ ...ROW, value, updatedAt })
      .onConflictDoUpdate({ target: [settings.owner, settings.key], set: { value, updatedAt } })
    return value
  }
}
