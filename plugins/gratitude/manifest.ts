import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'

export const manifest = defineManifest({
  id: 'gratitude',
  name: 'Gratitude',
  version: '0.1.0',
  description:
    'A daily gratitude journal: three entries a day with AI-written prompts, and an AI reflection on the journey so far.',
  apiVersion: SDK_API_VERSION,
  scene: { glyph: 'jar' },
  keywords: ['grateful', 'thankful', 'journal'],
  // The portal master (ADR-0025): no goals, nudges or automations shipped; reads are auto and
  // writes ask, until the owner says otherwise.
  master: defineMaster({}),
})
