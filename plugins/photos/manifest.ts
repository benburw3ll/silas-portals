import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'

export const manifest = defineManifest({
  // The id stays `photos` from before it kept videos and files (ADR-0078): ids, tables and action
  // names are public, so only its name changed.
  id: 'photos',
  name: 'Files',
  version: '0.3.0',
  description:
    'Keeps every photo, video and file sent to the bot, under Photos, Videos and Files tabs you view, save from and clean up.',
  apiVersion: SDK_API_VERSION,
  // Wide: the grid of photos takes as many 140 px columns as fit.
  sizes: { compact: { width: 400 }, wide: { width: 940, height: 800 }, tile: 1 },
  keywords: ['photo', 'picture', 'pic', 'gallery', 'video', 'file', 'files', 'document'],
  // Its own line (#1272): the day's line, else how many are kept and when the newest came, so
  // the console's rail never calls a portal holding photos "No data yet" (server/glance.ts).
  scene: { glyph: 'frame', glance: [{ id: 'line', label: 'At a glance', shape: 'line' }] },
  // The portal master (ADR-0025): it keeps what comes and wants nothing; deleting asks first.
  // Adding a photo and sending one to the chat are the widget's alone (ADR-0081): not tools.
  master: defineMaster({
    knows: {
      catalog: [
        'Every photo, video and file sent to the bot or added in the widget: when it came, its kind, size and caption.',
        'Whether a copy of each is in the folder the owner set for this portal.',
        'A kept photo itself, when the owner asks Silas to look at it again.',
        "Never what a video or a file says: its contents aren't read.",
      ],
      // The data catalog (#106): each row is a photo, video or file, by its stored bytes: media.
      data: [
        {
          name: 'photos_items',
          kind: 'table',
          about:
            'Every photo, video and file sent to the bot: its stored bytes, kind, name, size, caption and day',
          granularity: 'moment',
          class: 'media',
          readBy: ['photos.list', 'photos.image', 'photos.look', 'photos.file', 'photos.send'],
        },
      ],
    },
    may: { 'photos.delete': 'ask' },
  }),
})
