import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'

export const manifest = defineManifest({
  id: 'photos',
  name: 'Photos',
  version: '0.1.0',
  description: 'Keeps every photo sent to the bot, in a gallery you view, copy from and clean up.',
  apiVersion: SDK_API_VERSION,
  // Wide: the grid of photos takes as many 140 px columns as fit.
  sizes: { compact: { width: 400 }, wide: { width: 940, height: 800 }, tile: 1 },
  keywords: ['photo', 'picture', 'pic', 'gallery'],
  // Its own line (#1272): the day's line, else how many are kept and when the newest came, so
  // the console's rail never calls a portal holding photos "No data yet" (server/glance.ts).
  scene: { glyph: 'frame', glance: [{ id: 'line', label: 'At a glance', shape: 'line' }] },
  // The portal master (ADR-0025): it keeps what comes and wants nothing; deleting asks first.
  master: defineMaster({
    knows: {
      catalog: [
        'Every photo the owner sent the bot: when it came, its size and its caption.',
        'Whether a copy of each is in the folder the owner set for this portal.',
      ],
      // The data catalog (#106): each row is a photo, by its stored picture: media.
      data: [
        {
          name: 'photos_items',
          kind: 'table',
          about: 'Every photo sent to the bot: its stored picture, size, caption and day',
          granularity: 'moment',
          class: 'media',
          readBy: ['photos.list', 'photos.image'],
        },
      ],
    },
    may: { 'photos.delete': 'ask' },
  }),
})
