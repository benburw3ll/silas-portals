import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'

export const manifest = defineManifest({
  id: 'quit-that',
  name: 'Quit That',
  version: '0.1.0',
  description:
    'Habits to quit or cut down on: check in before each one, with a step-down daily limit and the benefits of waiting.',
  apiVersion: SDK_API_VERSION,
  scene: { glyph: 'chain' },
  keywords: ['habit', 'quit', 'craving', 'urge', 'cut down', 'check in'],
  // The portal master (ADR-0025): no goals, nudges or automations shipped; reads are auto and
  // writes ask, until the owner says otherwise.
  master: defineMaster({}),
})
