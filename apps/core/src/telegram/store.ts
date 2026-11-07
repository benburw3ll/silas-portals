// Telegram's state in `settings` (owner "telegram"): whether core runs the bot, the one chat it
// answers, and the offset of the next update to fetch, saved after every batch so a restart
// neither loses nor repeats one. The mode is off until `cli telegram enable` (ADR-0011). Beside
// it, per bot, the fingerprints of the profile and menu core last set on it (#203).
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import type { Db } from '../db/client.ts'
import { settings } from '../db/schema/core.ts'

export const TELEGRAM_MODES = ['off', 'on'] as const
export type TelegramMode = (typeof TELEGRAM_MODES)[number]

const State = z.object({
  mode: z.enum(TELEGRAM_MODES).catch('off'),
  /** The only chat core answers; captured by a private /start with the pairing code (#297). */
  chatId: z.number().nullable().catch(null),
  offset: z.int().min(0).catch(0),
})
export type TelegramState = z.output<typeof State>

const MenuMarks = z.object({
  /** The name and descriptions Telegram last took from core, as a fingerprint. */
  profile: z.string().nullable().catch(null),
  /** The command menu Telegram last took from core, as a fingerprint. */
  commands: z.string().nullable().catch(null),
  /** Telegram asked core to wait (a 429) until then: no start sets anything before it. */
  retryAt: z.string().nullable().catch(null),
})
export type MenuMarks = z.output<typeof MenuMarks>
const Menus = z.record(z.string(), MenuMarks).catch({})

const ROW = { owner: 'telegram', key: 'state' } as const
const MENU_ROW = { owner: 'telegram', key: 'menu' } as const

export class TelegramStore {
  readonly #db: Db

  constructor(db: Db) {
    this.#db = db
  }

  async #read(row: { owner: string; key: string }): Promise<unknown> {
    const [found] = await this.#db.orm
      .select({ value: settings.value })
      .from(settings)
      .where(and(eq(settings.owner, row.owner), eq(settings.key, row.key)))
    return found?.value ?? {}
  }

  async #write(row: { owner: string; key: string }, value: unknown, at: Date): Promise<void> {
    const updatedAt = at.toISOString()
    await this.#db.orm
      .insert(settings)
      .values({ ...row, value, updatedAt })
      .onConflictDoUpdate({ target: [settings.owner, settings.key], set: { value, updatedAt } })
  }

  async get(): Promise<TelegramState> {
    return State.parse(await this.#read(ROW))
  }

  async update(patch: Partial<TelegramState>, at = new Date()): Promise<TelegramState> {
    const value = State.parse({ ...(await this.get()), ...patch })
    await this.#write(ROW, value, at)
    return value
  }

  /** What core last set on `bot` ("<client>:<key>"); all null when it never set anything. */
  async menu(bot: string): Promise<MenuMarks> {
    return MenuMarks.parse(Menus.parse(await this.#read(MENU_ROW))[bot] ?? {})
  }

  async noteMenu(bot: string, marks: MenuMarks, at = new Date()): Promise<void> {
    const menus = Menus.parse(await this.#read(MENU_ROW))
    await this.#write(MENU_ROW, { ...menus, [bot]: MenuMarks.parse(marks) }, at)
  }
}
