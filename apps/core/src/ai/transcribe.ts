// Speech becomes text (ADR-0028): one Transcriber interface, which the home's voice setting picks.
// The setting is one `settings` row (owner "ai", key "voice"), off until the owner turns it on, and
// read for every note, field by field: a value that doesn't fit is its default. Only the owner
// changes it (`cli ai voice set`): it decides whether audio leaves the hub. The audio itself is
// never kept, and a transcriber's text is logged nowhere.
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import type { Db } from '../db/client.ts'
import { settings } from '../db/schema/core.ts'

export interface VoiceAudio {
  data: Uint8Array
  mediaType: 'audio/ogg'
  /** Its length, as the door states it. */
  seconds: number
  /** ISO 639-1, or absent to let the transcriber detect it. */
  language?: string
}

export interface Transcriber {
  /** The ledger's `model`, such as "groq:whisper-large-v3-turbo". */
  readonly model: string
  /** The list price of `seconds` of audio, in US dollars. 0 for one that runs on the hub. */
  priceUsd(seconds: number): number
  /** Rejects with a TranscribeSentError when the audio may have reached the provider. */
  transcribe(audio: VoiceAudio, signal: AbortSignal): Promise<{ text: string }>
}

/** The call failed after the audio may have reached the provider, so it may be billed. */
export class TranscribeSentError extends Error {
  override name = 'TranscribeSentError'

  constructor(cause: unknown) {
    super('the transcription broke off after the audio was sent', { cause })
  }
}

/** The provider answered with an error status: it refused the audio, so nothing is billed. */
export class TranscribeRefused extends Error {
  override name = 'TranscribeRefused'
  readonly status: number

  constructor(status: number) {
    super(`the transcriber refused the audio (${String(status)})`)
    this.status = status
  }
}

/** The largest voice note core takes, whatever its stated length. */
export const MAX_VOICE_BYTES = 5 * 1024 * 1024

export const TRANSCRIBERS = ['off', 'groq'] as const
export type TranscriberName = (typeof TRANSCRIBERS)[number]

export interface VoiceSettings {
  transcriber: TranscriberName
  /** "auto", or an ISO 639-1 code. */
  language: string
  /** The longest note taken, in seconds. */
  maxSeconds: number
}

export const DEFAULT_VOICE: Readonly<VoiceSettings> = Object.freeze({
  transcriber: 'off',
  language: 'auto',
  maxSeconds: 120,
})

export const MAX_SECONDS_RANGE = Object.freeze({ min: 5, max: 300 })

/** The Groq key's name, live or dev, as AI_KEY_SECRETS is Claude's. */
export const GROQ_KEY_SECRETS = { live: 'groq.api-key', dev: 'groq.dev-api-key' } as const

const FIELDS = {
  transcriber: z.enum(TRANSCRIBERS),
  // Checked by shape only: a code the provider refuses fails the note like any provider error.
  language: z.union([z.literal('auto'), z.string().regex(/^[a-z]{2}$/)]),
  maxSeconds: z.int().min(MAX_SECONDS_RANGE.min).max(MAX_SECONDS_RANGE.max),
} as const

export const VoicePatch = z.strictObject({
  transcriber: FIELDS.transcriber.optional(),
  language: FIELDS.language.optional(),
  maxSeconds: FIELDS.maxSeconds.optional(),
})
export type VoicePatch = z.infer<typeof VoicePatch>

/** A stored value as settings: each field that fits, the default for each that doesn't. */
export function readVoice(saved: unknown): VoiceSettings {
  const out: VoiceSettings = { ...DEFAULT_VOICE }
  if (typeof saved !== 'object' || saved === null || Array.isArray(saved)) return out
  const row = saved as Record<string, unknown>
  const transcriber = FIELDS.transcriber.safeParse(row.transcriber)
  if (transcriber.success) out.transcriber = transcriber.data
  const language = FIELDS.language.safeParse(row.language)
  if (language.success) out.language = language.data
  const maxSeconds = FIELDS.maxSeconds.safeParse(row.maxSeconds)
  if (maxSeconds.success) out.maxSeconds = maxSeconds.data
  return out
}

/** A change that doesn't fit: the message says why. */
export class VoiceError extends Error {
  override name = 'VoiceError'
}

const OWNER = 'ai'
const KEY = 'voice'

export class VoiceStore {
  readonly #db: Db

  constructor(db: Db) {
    this.#db = db
  }

  async get(): Promise<VoiceSettings> {
    const [row] = await this.#db.orm
      .select({ value: settings.value })
      .from(settings)
      .where(and(eq(settings.owner, OWNER), eq(settings.key, KEY)))
    return readVoice(row?.value)
  }

  /** Changes some fields; rejects with a VoiceError if the change doesn't fit. */
  async update(
    patch: unknown,
    at = new Date(),
  ): Promise<{ before: VoiceSettings; after: VoiceSettings }> {
    const parsed = VoicePatch.safeParse(patch)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      const field = issue?.path.join('.') ?? ''
      throw new VoiceError(`Voice setting "${field}": ${issue?.message ?? 'invalid'}.`)
    }
    const before = await this.get()
    const after: VoiceSettings = { ...before }
    if (parsed.data.transcriber !== undefined) after.transcriber = parsed.data.transcriber
    if (parsed.data.language !== undefined) after.language = parsed.data.language
    if (parsed.data.maxSeconds !== undefined) after.maxSeconds = parsed.data.maxSeconds
    const value = { ...after }
    const updatedAt = at.toISOString()
    await this.#db.orm
      .insert(settings)
      .values({ owner: OWNER, key: KEY, value, updatedAt })
      .onConflictDoUpdate({ target: [settings.owner, settings.key], set: { value, updatedAt } })
    return { before, after }
  }
}

/** A length as the owner reads it: "45 s", "2 min" or "1 min 30 s". */
export function formatSeconds(seconds: number): string {
  const s = Math.round(seconds)
  if (s < 60) return `${String(s)} s`
  const min = Math.floor(s / 60)
  const rest = s % 60
  return rest === 0 ? `${String(min)} min` : `${String(min)} min ${String(rest)} s`
}
