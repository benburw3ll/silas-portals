// What waits to be sent (#209): alerts held through quiet hours, a failed send's one retry, the
// alerts folded into the next summary, and when recent alerts went (for the ceiling). Kept in
// memory and written to one `settings` row (owner "alerts", key "outbox") on every change, so a
// restart neither loses a held alert nor resets the hour. The row stays small: at most one held
// alert and one held resolve line per alert name (older ones are folded or dropped), folded keys
// as ids, and no photos. A held photo alert that lives through a restart goes as its text alone.
import type { AlertMessage } from '@silas/sdk'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import type { Db } from '../db/client.ts'
import { settings } from '../db/schema/core.ts'

const ROW = { owner: 'alerts', key: 'outbox' } as const

export const HOUR_MS = 60 * 60_000

/** An alert waiting: until quiet hours end, or for its one retry. Times are epoch ms. */
export type Waiting =
  | {
      kind: 'held'
      name: string
      key: string
      message: AlertMessage
      at: number
      /** A resolve's line, not the alert: it goes as a plain message. */
      note?: true
      /** Held when its retry came due: that retry is the last try, and it expires then. */
      expires?: number
    }
  | {
      kind: 'retry'
      name: string
      key: string
      message: AlertMessage
      /** When it was raised, or released after quiet hours: its expiry counts from here. */
      at: number
      due: number
      expires: number
    }

/** Alert name → the keys folded into the next summary. */
export type Folded = Map<string, Set<string>>

const Button = z.object({ text: z.string(), id: z.string() })
const Saved = z.object({
  waiting: z
    .array(
      z.object({
        kind: z.enum(['held', 'retry']),
        name: z.string(),
        key: z.string(),
        text: z.string(),
        buttons: z.array(z.array(Button)).optional(),
        silent: z.boolean().optional(),
        at: z.number(),
        note: z.boolean().optional(),
        due: z.number().optional(),
        expires: z.number().optional(),
      }),
    )
    .catch([]),
  folded: z.record(z.string(), z.array(z.string())).catch({}),
  sent: z.array(z.number()).catch([]),
})

const id = (name: string, key: string) => `${name}\u0000${key}`

export class Outbox {
  readonly #db: Db
  #loading: Promise<void> | null = null
  readonly #waiting = new Map<string, Waiting>()
  #folded: Folded = new Map()
  /** When each alert in the last hour went, oldest first. */
  #sent: number[] = []

  constructor(db: Db) {
    this.#db = db
  }

  /** Reads the saved row once; later calls wait for that read. A failed read is tried again. */
  load(): Promise<void> {
    this.#loading ??= this.#read().catch((err: unknown) => {
      this.#loading = null
      throw err
    })
    return this.#loading
  }

  async #read(): Promise<void> {
    const [row] = await this.#db.orm
      .select({ value: settings.value })
      .from(settings)
      .where(and(eq(settings.owner, ROW.owner), eq(settings.key, ROW.key)))
    const saved = Saved.safeParse(row?.value ?? {})
    if (!saved.success) return
    for (const w of saved.data.waiting) {
      const message: AlertMessage = {
        text: w.text,
        ...(w.buttons === undefined ? {} : { buttons: w.buttons }),
        ...(w.silent === true ? { silent: true } : {}),
      }
      const base = { name: w.name, key: w.key, message, at: w.at }
      this.#waiting.set(
        id(w.name, w.key),
        w.kind === 'held'
          ? {
              kind: 'held',
              ...base,
              ...(w.note === true ? { note: true } : {}),
              ...(w.expires === undefined ? {} : { expires: w.expires }),
            }
          : { kind: 'retry', ...base, due: w.due ?? w.at, expires: w.expires ?? w.at },
      )
    }
    for (const [name, keys] of Object.entries(saved.data.folded)) {
      this.#folded.set(name, new Set(keys))
    }
    this.#sent = saved.data.sent
  }

  async save(at: Date): Promise<void> {
    const value = {
      waiting: [...this.#waiting.values()].map((w) => ({
        kind: w.kind,
        name: w.name,
        key: w.key,
        text: w.message.text,
        ...(w.message.buttons === undefined ? {} : { buttons: w.message.buttons }),
        ...(w.message.silent === true ? { silent: true } : {}),
        at: w.at,
        ...(w.kind === 'held' && w.note === true ? { note: true } : {}),
        ...(w.kind === 'retry' ? { due: w.due } : {}),
        ...(w.expires === undefined ? {} : { expires: w.expires }),
      })),
      folded: Object.fromEntries([...this.#folded].map(([name, keys]) => [name, [...keys]])),
      sent: this.#sent,
    }
    const updatedAt = at.toISOString()
    await this.#db.orm
      .insert(settings)
      .values({ ...ROW, value, updatedAt })
      .onConflictDoUpdate({ target: [settings.owner, settings.key], set: { value, updatedAt } })
  }

  get(name: string, key: string): Waiting | undefined {
    return this.#waiting.get(id(name, key))
  }

  /** Every waiting alert, oldest first. */
  list(): Waiting[] {
    return [...this.#waiting.values()].sort((a, b) => a.at - b.at)
  }

  /** The alert's held alert (or held resolve line), whatever its key. */
  heldOf(name: string, note: boolean): Waiting | undefined {
    for (const w of this.#waiting.values()) {
      if (w.kind === 'held' && w.name === name && (w.note === true) === note) return w
    }
    return undefined
  }

  /** Puts a key in waiting; it leaves the summary, since it goes on its own. */
  put(w: Waiting): void {
    this.#waiting.set(id(w.name, w.key), w)
    this.unfold(w.name, w.key)
  }

  /** Removes the key's waiting alert, if any, and answers it. */
  take(name: string, key: string): Waiting | undefined {
    const w = this.#waiting.get(id(name, key))
    this.#waiting.delete(id(name, key))
    return w
  }

  isFolded(name: string, key: string): boolean {
    return this.#folded.get(name)?.has(key) === true
  }

  /** Moves the key into the next summary (out of waiting); answers whether anything changed. */
  fold(name: string, key: string): boolean {
    const waited = this.take(name, key) !== undefined
    const keys = this.#folded.get(name) ?? new Set<string>()
    if (keys.has(key)) return waited
    keys.add(key)
    this.#folded.set(name, keys)
    return true
  }

  /** Takes the key out of the next summary (it went, or was resolved); answers whether it was in. */
  unfold(name: string, key: string): boolean {
    const keys = this.#folded.get(name)
    if (keys?.delete(key) !== true) return false
    if (keys.size === 0) this.#folded.delete(name)
    return true
  }

  hasFolded(): boolean {
    return this.#folded.size > 0
  }

  /** Empties the summary and answers what was in it. */
  takeFolded(): Folded {
    const folded = this.#folded
    this.#folded = new Map()
    return folded
  }

  /** Puts a summary that surely didn't go back, beside anything folded since. */
  refold(folded: Folded): void {
    for (const [name, keys] of folded) for (const key of keys) this.fold(name, key)
  }

  /** How many alerts went in the hour before `now`. */
  sentInHour(now: number): number {
    this.#sent = this.#sent.filter((t) => now - t < HOUR_MS)
    return this.#sent.length
  }

  noteSent(now: number): void {
    this.sentInHour(now)
    this.#sent.push(now)
  }

  /** Nothing waits and nothing is folded: a tick has nothing to do. */
  idle(): boolean {
    return this.#waiting.size === 0 && this.#folded.size === 0
  }

  counts(): { held: number; retrying: number; folded: number } {
    let held = 0
    for (const w of this.#waiting.values()) if (w.kind === 'held') held++
    let folded = 0
    for (const keys of this.#folded.values()) folded += keys.size
    return { held, retrying: this.#waiting.size - held, folded }
  }
}
