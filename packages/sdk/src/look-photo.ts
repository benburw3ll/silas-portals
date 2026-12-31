// A picture an action hands to Silas to look at (ADR-0098): a kept room photo, or one the owner
// sent to the bot earlier. An action whose output has a top-level `lookPhoto` field of this shape
// gets the picture put in front of Claude with the rest of its result: the bytes leave the JSON
// (a note stands in their place) and go as an image inside the tool's result, in the outside
// wrapper. From then on every change of that turn waits for the owner's Run, as after a photo
// sent with the message. Outside a turn of Silas's (HTTP callers, a widget) it's plain data.
//
// Not a chat photo (chat-photo.ts): that one goes to the owner's chat and Claude never sees it.
import { z } from 'zod'
import { AI_IMAGE_TYPES } from './ai.ts'

/** The output field the assistant looks for. */
export const LOOK_PHOTO_FIELD = 'lookPhoto'

/** The largest picture Claude takes, before base64: 5 MiB once encoded. */
export const MAX_LOOK_PHOTO_BYTES = Math.floor((5 * 1024 * 1024 * 3) / 4)

/** The longest side, in pixels, of a picture Claude takes. */
export const MAX_LOOK_PHOTO_SIDE = 8000

export const LookPhoto = z.object({
  type: z.enum(AI_IMAGE_TYPES),
  /** The picture, base64 without a `data:` prefix; at most MAX_LOOK_PHOTO_BYTES once decoded. */
  data: z.base64().min(1),
})
export type LookPhoto = z.infer<typeof LookPhoto>

/** What Claude reads in the field's place. */
export const LOOK_PHOTO_NOTES = {
  shown: 'the picture is right after this result, inside <outside source="photo">: look at it',
  invalid: 'not shown: not a JPEG, PNG, GIF or WebP picture',
  'too-big': 'not shown: the picture is larger than a model can take',
  withheld: 'not shown: the owner keeps pictures from the AI (Privacy, in the hub)',
} as const
export type LookPhotoNote = keyof typeof LOOK_PHOTO_NOTES

/** How an output's `lookPhoto` reads before anything goes to Claude. */
export type LookPhotoPick =
  /** No field (or null): the output goes on as it is. */
  | { kind: 'none' }
  /** The field can't be shown as it is: it becomes this note. */
  | { kind: 'refused'; note: 'invalid' | 'too-big' }
  | { kind: 'photo'; photo: LookPhoto; bytes: number }

/** How many bytes a base64 text holds: no Buffer here, the SDK also loads in a browser. */
const base64Bytes = (data: string): number =>
  Math.floor((data.length * 3) / 4) - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0)

/** Reads an output's `lookPhoto`: the picture to show, why it can't be, or that there is none. */
export function pickLookPhoto(output: unknown): LookPhotoPick {
  if (typeof output !== 'object' || output === null || Array.isArray(output)) {
    return { kind: 'none' }
  }
  const raw = (output as Record<string, unknown>)[LOOK_PHOTO_FIELD] ?? null
  if (raw === null) return { kind: 'none' }
  const parsed = LookPhoto.safeParse(raw)
  if (!parsed.success) return { kind: 'refused', note: 'invalid' }
  const bytes = base64Bytes(parsed.data.data)
  if (bytes > MAX_LOOK_PHOTO_BYTES) return { kind: 'refused', note: 'too-big' }
  return { kind: 'photo', photo: parsed.data, bytes }
}
