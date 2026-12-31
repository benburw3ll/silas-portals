// A picture a tool hands Claude to look at (ADR-0098): an action whose output has a top-level
// `lookPhoto` (the SDK's LookPhoto, such as a kept room photo) gets it put in front of the model
// with the rest of its result. Claude's JSON keeps a note in the picture's place: shown, or why
// not. The bytes come from the action only: nothing here fetches or opens a picture. A picture
// is media: it goes only while the owner lets media go to the AI (#112). Logs carry the note and
// the size, never the bytes.
import {
  LOOK_PHOTO_FIELD,
  LOOK_PHOTO_NOTES,
  pickLookPhoto,
  type AiImageType,
  type LookPhotoNote,
} from '@silas/sdk'

export interface Looked {
  /** The output as Claude's JSON gets it: the picture replaced by a note. */
  output: unknown
  /** The picture to send after the JSON; null when none is shown. */
  image: { mediaType: AiImageType; data: string } | null
  /** What happened to the picture; null when the output had none. */
  note: LookPhotoNote | null
  /** The picture's size, for the log; 0 when none is shown. */
  bytes: number
}

/**
 * Takes an output's `lookPhoto` out of it. `mediaToAi` is whether the owner lets media go to the
 * AI now: when not, the picture stays here and the note says so.
 */
export function takeLookPhoto(output: unknown, mediaToAi: boolean): Looked {
  const pick = pickLookPhoto(output)
  if (pick.kind === 'none') return { output, image: null, note: null, bytes: 0 }
  const note: LookPhotoNote = pick.kind === 'refused' ? pick.note : mediaToAi ? 'shown' : 'withheld'
  return {
    // Spread keeps the fields where they were; only this one's value changes.
    output: { ...(output as Record<string, unknown>), [LOOK_PHOTO_FIELD]: LOOK_PHOTO_NOTES[note] },
    image:
      pick.kind === 'photo' && note === 'shown'
        ? { mediaType: pick.photo.type, data: pick.photo.data }
        : null,
    note,
    bytes: pick.kind === 'photo' && note === 'shown' ? pick.bytes : 0,
  }
}
