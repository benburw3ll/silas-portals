import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'

export const manifest = defineManifest({
  id: 'red-light',
  name: 'Red Light',
  version: '0.1.0',
  description: 'Keeps the score of red lights dodged and fixed.',
  apiVersion: SDK_API_VERSION,
  keywords: ['red light', 'red lights', 'dodged'],
  // Core's lock nudge events and the lights portal's lock event (#491): it only listens, and its
  // `uses` stays empty, so it changes nothing outside itself.
  listens: ['core.nudgeStarted', 'core.nudgeEnded', 'core.nudgeDodged', 'hue.lockChanged'],
  noNamedEvents:
    'It keeps the score of other portals’ nudges, so nothing happens in it that another portal would wait for.',
  scene: { glyph: 'bulb', glance: [{ id: 'line', label: 'Red lights', shape: 'line' }] },
  // The portal master (ADR-0025): a daily line from its own table; no wants, nothing it may do
  // outside itself. It has no write action since the hint went (#588).
  master: defineMaster({}),
})
