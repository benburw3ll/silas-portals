// The owner's findings about the app (#505): a line from the finding hotkey or Telegram, and the
// hotkey's capture of the Silas Portals windows as a PNG in core's own blob folder. No AI touches
// them and nothing sends them anywhere; logs carry ids, counts, sizes and times, never the text or
// the image. Writes take turns, so a delete can't remove a capture a save is about to point at.
import type { PluginBlobs } from '@silas/sdk'
import { and, desc, eq, ne } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import { findings, type FINDING_SOURCES } from '../db/schema/core.ts'
import { errFields, type Logger } from '../log.ts'

export type FindingSource = (typeof FINDING_SOURCES)[number]
export type Finding = typeof findings.$inferSelect

export const MAX_FINDING_CHARS = 2000
/** The largest capture kept: 8 MB, far over a compressed PNG of one monitor. */
export const MAX_CAPTURE_BYTES = 8 * 1024 * 1024

/** A finding the owner can't save as given: its text, or its capture. */
export class FindingError extends Error {
  override name = 'FindingError'
}

/** The text as kept: trimmed, 1 to 2000 characters; null when it doesn't fit. */
export function findingText(raw: string): string | null {
  const text = raw.trim()
  return text.length === 0 || text.length > MAX_FINDING_CHARS ? null : text
}

export class FindingsStore {
  readonly #db: Db
  readonly #blobs: PluginBlobs
  readonly #log: Logger
  readonly #now: () => Date
  #turn: Promise<unknown> = Promise.resolve()

  readonly #saved: ((finding: Finding, chat: string | null) => Promise<unknown>) | undefined

  constructor(opts: {
    db: Db
    blobs: PluginBlobs
    log: Logger
    now?: () => Date
    /**
     * Told of each finding once it is saved, with the Telegram chat it came from (#1201: it marks
     * the turn it is likely about). A failure is logged by its name; the finding stays saved.
     */
    saved?: (finding: Finding, chat: string | null) => Promise<unknown>
  }) {
    this.#saved = opts.saved
    this.#db = opts.db
    this.#blobs = opts.blobs
    this.#log = opts.log
    this.#now = opts.now ?? (() => new Date())
  }

  /** Runs `fn` after every write before it, so writes never interleave. */
  #inTurn<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.#turn.then(fn, fn)
    this.#turn = run.catch(() => undefined)
    return run
  }

  /**
   * Saves a finding: its capture first (a PNG of at most MAX_CAPTURE_BYTES), then the row. When the
   * row can't be written, a capture no other finding shares is removed again, so nothing is left
   * behind; a FindingError says what was refused.
   */
  add(input: {
    text: string
    source: FindingSource
    capture?: Uint8Array | null
    /** When it was said, if earlier than now (a Telegram message core got late). */
    at?: Date
    /** The Telegram chat it came from (#1201); none for the hotkey's. */
    chat?: string
  }): Promise<Finding> {
    return this.#inTurn(async () => {
      const text = findingText(input.text)
      if (text === null) {
        throw new FindingError(`A finding is 1 to ${String(MAX_FINDING_CHARS)} characters.`)
      }
      const data = input.capture ?? null
      if (data !== null && data.length > MAX_CAPTURE_BYTES) {
        throw new FindingError('The capture is over 8 MB.')
      }
      let capture: string | null = null
      if (data !== null) {
        try {
          capture = (await this.#blobs.put(data, { types: ['image/png'] })).id
        } catch (err) {
          if ((err as { code?: unknown }).code === 'invalid_blob') {
            throw new FindingError('The capture is not a PNG.')
          }
          throw err
        }
      }
      let row: Finding
      try {
        row = this.#db.orm
          .insert(findings)
          .values({
            text,
            source: input.source,
            capture,
            createdAt: (input.at ?? this.#now()).toISOString(),
          })
          .returning()
          .get()
      } catch (err) {
        // The capture no row points at goes again; a failure here is logged, the insert's thrown.
        if (capture !== null && !this.#shared(capture, null)) {
          await this.#blobs.delete(capture).catch((e: unknown) => {
            this.#log.warn(
              { err: errFields(e) },
              "a finding's capture was left after a failed save",
            )
          })
        }
        throw err
      }
      this.#log.info(
        {
          finding: row.id,
          source: row.source,
          chars: text.length,
          captureBytes: data?.length ?? 0,
        },
        'finding saved',
      )
      try {
        await this.#saved?.(row, input.chat ?? null)
      } catch (err) {
        this.#log.warn({ finding: row.id, error: (err as Error).name }, 'could not link a finding')
      }
      return row
    })
  }

  /** Every finding, newest first. */
  list(): Finding[] {
    return this.#db.orm
      .select()
      .from(findings)
      .orderBy(desc(findings.createdAt), desc(findings.id))
      .all()
  }

  get(id: number): Finding | null {
    return this.#db.orm.select().from(findings).where(eq(findings.id, id)).get() ?? null
  }

  /**
   * A finding's capture as PNG bytes; null when it has none, or its file is gone or isn't a PNG
   * (a file of another type under its id is never served as one).
   */
  async capture(id: number): Promise<Uint8Array | null> {
    const blob = this.get(id)?.capture ?? null
    if (blob === null) return null
    const kept = await this.#blobs.get(blob)
    return kept?.type === 'image/png' ? kept.data : null
  }

  /**
   * Deletes a finding and its capture: the capture first (unless another finding shares the same
   * bytes), then the row. A delete cut off between the two leaves the row without its file, and
   * deleting it again finishes it; the other order could leave a file nothing points at.
   */
  delete(id: number): Promise<boolean> {
    return this.#inTurn(async () => {
      const row = this.get(id)
      if (row === null) return false
      if (row.capture !== null && !this.#shared(row.capture, id)) {
        await this.#blobs.delete(row.capture)
      }
      this.#db.orm.delete(findings).where(eq(findings.id, id)).run()
      this.#log.info({ finding: id, hadCapture: row.capture !== null }, 'finding deleted')
      return true
    })
  }

  /** Whether a finding other than `except` points at this capture. */
  #shared(capture: string, except: number | null): boolean {
    const other = this.#db.orm
      .select({ id: findings.id })
      .from(findings)
      .where(
        and(eq(findings.capture, capture), except === null ? undefined : ne(findings.id, except)),
      )
      .get()
    return other !== undefined
  }
}
