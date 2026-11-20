// Photos's public contract: what its widget, the assistant and HTTP callers see (ADR-0041). No
// server code here, so the widget imports it too. Names are public: once released, renaming an
// action or event needs an alias.
import { defineAction, defineEvent, EventId } from '@silas/sdk'
import { z } from 'zod'

/** A row id: a UUIDv7 (ADR-0020 rule 4). */
export const PhotoId = z.uuid()

/** One kept photo as the widget and Silas see it: never its bytes. */
export const Item = z.object({
  id: PhotoId,
  /** When it was kept. */
  at: z.iso.datetime(),
  /** The owner's day it was kept on. */
  day: z.iso.date(),
  mediaType: z.string(),
  width: z.int().min(0),
  height: z.int().min(0),
  bytes: z.int().min(0),
  /** The caption it came with; "" when none. */
  caption: z.string(),
  /** Its file's name in the owner's folder. */
  fileName: z.string(),
  /** Whether a copy was written to the portal's own folder. */
  inFolder: z.boolean(),
})
export type Item = z.output<typeof Item>

/** The most photos one list call returns. */
export const MAX_LIST = 500

/** A page of photos, newest first, and how many there are in all. */
export const ListOutput = z.object({ items: z.array(Item), total: z.int().min(0) })

export const list = defineAction({
  name: 'photos.list',
  label: 'List the photos',
  description:
    'Lists the photos the owner sent to the bot, newest first: when each came, its size and its caption, and how many there are in all. Use it when the owner asks which photos were saved, how many, or when one came.',
  input: z.object({
    limit: z.int().min(1).max(MAX_LIST).default(24).describe('How many photos to return.'),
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

/** The most photos one delete removes. */
export const MAX_DELETE = 100

export const remove = defineAction({
  name: 'photos.delete',
  label: 'Delete photos',
  description:
    "Deletes kept photos for good: their rows, their stored bytes and their copies in the owner's folder.",
  input: z.object({
    ids: z.array(PhotoId).min(1).max(MAX_DELETE).describe('The photos to delete.'),
  }),
  output: z.object({ deleted: z.int().min(0), total: z.int().min(0) }),
  mutates: true,
  tool: false,
  automatable: false,
  risk: 'delete',
})

/** For the portal's own widget: how many photos there are now. */
export const updated = defineEvent({
  topic: 'photos.updated',
  description: 'Sent when a photo is kept or deleted, with how many there are.',
  payload: z.object({ total: z.int().min(0), at: z.iso.datetime() }),
})

/** A named event (ADR-0026): a photo was kept, for other portals and automations. */
export const kept = defineEvent({
  topic: 'photos.kept',
  description: 'Sent once for each new photo kept, with its id and when.',
  payload: z.object({ id: EventId, at: z.iso.datetime() }),
  retain: false,
})
