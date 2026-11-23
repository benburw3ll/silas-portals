// Voice notes from the owner (#212, ADR-0028): the lines core says about them, and what a note is
// before anything is fetched. Core writes these lines itself, with no AI. The audio is never kept
// and the text is logged nowhere.
import { formatSeconds } from '../ai/transcribe.ts'
import type { TgMessage, TgVoice } from './client.ts'
import { notTypedOf, quotedOf } from './kinds.ts'

export const VOICE_SETUP_LINE =
  "Voice notes aren't set up yet. On the hub, <code>cli ai voice</code> shows the two steps. Until then, type it out."
export const VOICE_KIND_LINE =
  "I can't read that kind of voice note. Type it out as text and I'll answer that."
export const VOICE_FAILED_LINE =
  "⚠️ I couldn't turn that voice note into text. Send it again, or type it out."
export const VOICE_EMPTY_LINE = "I couldn't make out any words in that voice note."

/** The line for a note over the home's length cap ("2 min"). */
export const voiceTooLongLine = (maxSeconds: number): string =>
  `That voice note is too long: I take up to ${formatSeconds(maxSeconds)}. Send a shorter one, or type it out.`

/** A voice note as the door hands it on: its file, caption and quote. No audio. */
export interface SentVoice {
  /** Null when the note didn't read as one. */
  voice: TgVoice | null
  caption: string
  quoted?: string
  /**
   * It was forwarded, or sent through an inline bot (#306): someone else's note and caption, so
   * never a command or a claim, and both reach Silas as outside text.
   */
  forwarded?: true
}

/** A voice message's note, caption and quote; undefined when it isn't a voice note. */
export function sentVoiceOf(m: TgMessage): SentVoice | undefined {
  if (m.voice === undefined) return undefined
  const quoted = quotedOf(m)
  return {
    voice: m.voice,
    caption: (m.caption ?? '').trim(),
    ...(quoted === undefined ? {} : { quoted }),
    ...(notTypedOf(m) ? { forwarded: true as const } : {}),
  }
}

/** What a claim sees of spoken words: without their last full stop, question or exclamation mark. */
export const forClaims = (text: string): string => text.trim().replace(/[.?!]$/, '')
