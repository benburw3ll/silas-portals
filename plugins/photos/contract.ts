// Files's public contract: what its widget, the assistant and HTTP callers see (ADR-0041,
// ADR-0078). The portal's id and names stay `photos.*` from before it kept videos and files:
// they are public, and renaming one needs an alias. No server code here, so the widget imports it
// too.
import { defineAction, defineEvent, EventId } from '@silas/sdk'
import { z } from 'zod'

/** A row id: a UUIDv7 (ADR-0020 rule 4). */
export const PhotoId = z.uuid()

/** What a kept item is, and the tab it shows under. */
export const KINDS = ['photo', 'video', 'file'] as const
export const Kind = z.enum(KINDS)
export type Kind = z.output<typeof Kind>

/** One kept photo, video or file as the widget and Silas see it: never its bytes. */
export const Item = z.object({
  id: PhotoId,
  kind: Kind,
  /** When it was kept. */
  at: z.iso.datetime(),
  /** The owner's day it was kept on. */
  day: z.iso.date(),
  mediaType: z.string(),
  /** A video's or file's name as it came, made safe; "" for a photo. */
  name: z.string(),
  width: z.int().min(0),
  height: z.int().min(0),
  /** A video's length in seconds; 0 otherwise. */
  seconds: z.int().min(0),
  bytes: z.int().min(0),
  /** The caption it came with; "" when none. */
  caption: z.string(),
  /** Its file's name in the owner's folder. */
  fileName: z.string(),
  /** Whether a copy was written to the portal's own folder. */
  inFolder: z.boolean(),
})
export type Item = z.output<typeof Item>

/** The most items one list call returns. */
export const MAX_LIST = 500

/** A page of items, newest first, how many there are of that kind, and how many of each. */
export const ListOutput = z.object({
  items: z.array(Item),
  total: z.int().min(0),
  counts: z.object({ photo: z.int().min(0), video: z.int().min(0), file: z.int().min(0) }),
})

export const list = defineAction({
  name: 'photos.list',
  label: 'List the files',
  description:
    'Lists the photos, videos and files the owner sent to the bot, newest first: when each came, its kind, name, size and caption, and how many there are. Pass kind for one kind only. Use it when the owner asks which photos, videos or files were saved, how many, or when one came.',
  input: z.object({
    kind: Kind.optional().describe(
      'Only photos, only videos or only files; every kind if left out.',
    ),
    limit: z.int().min(1).max(MAX_LIST).default(24).describe('How many to return.'),
    offset: z.int().min(0).default(0).describe('How many of the newest to skip first.'),
  }),
  output: ListOutput,
})

export const image = defineAction({
  name: 'photos.image',
  description: 'One kept photo, as base64, for the widget to show, copy or save.',
  input: z.object({ id: PhotoId }),
  output: z.object({ type: z.string(), data: z.base64() }),
  tool: false,
})

export const file = defineAction({
  name: 'photos.file',
  description:
    'One kept video or file, as base64, for the widget to play a video or save a file. Never opened or read: a file goes back exactly as it came.',
  input: z.object({ id: PhotoId }),
  output: z.object({ type: z.string(), name: z.string(), data: z.base64() }),
  tool: false,
  automatable: false,
})

/** The most items one delete removes. */
export const MAX_DELETE = 100

export const remove = defineAction({
  name: 'photos.delete',
  label: 'Delete files',
  description:
    "Deletes kept photos, videos or files for good: their rows, their stored bytes and their copies in the owner's folder.",
  input: z.object({
    ids: z.array(PhotoId).min(1).max(MAX_DELETE).describe('The items to delete.'),
  }),
  output: z.object({ deleted: z.int().min(0), total: z.int().min(0) }),
  mutates: true,
  tool: false,
  automatable: false,
  risk: 'delete',
})

/** For the portal's own widget: how many items there are now. */
export const updated = defineEvent({
  topic: 'photos.updated',
  description: 'Sent when a photo, video or file is kept or deleted, with how many there are.',
  payload: z.object({ total: z.int().min(0), at: z.iso.datetime() }),
})

/** A named event (ADR-0026): something was kept, for other portals and automations. */
export const kept = defineEvent({
  topic: 'photos.kept',
  description: 'Sent once for each new photo, video or file kept, with its id and when.',
  payload: z.object({ id: EventId, at: z.iso.datetime() }),
  retain: false,
})
