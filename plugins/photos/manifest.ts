import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'

export const manifest = defineManifest({
  id: 'photos',
  name: 'Photos',
  version: '0.1.0',
  description: 'Keeps every photo sent to the bot, in a gallery you view, copy from and clean up.',
  apiVersion: SDK_API_VERSION,
  keywords: ['photo', 'picture', 'pic', 'gallery'],
  scene: { glyph: 'frame' },
  // The portal master (ADR-0025): it keeps what comes and wants nothing; deleting asks first.
  master: defineMaster({
    knows: {
      catalog: [
        'Every photo the owner sent the bot: when it came, its size and its caption.',
        'Whether a copy of each is in the folder the owner set for this portal.',
      ],
    },
    may: { 'photos.delete': 'ask' },
  }),
})
