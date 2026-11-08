import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'

export const manifest = defineManifest({
  id: 'hue',
  name: 'Hue',
  version: '0.1.0',
  description:
    'Smart lights: rooms, lamps, brightness, scenes, colours and AI moods, with how long each room has been on.',
  apiVersion: SDK_API_VERSION,
  scene: { glyph: 'lamp' },
  keywords: [
    'light',
    'lamp',
    'bulb',
    'scene',
    'bright',
    'brighter',
    'brightness',
    'dim',
    'dimmer',
    'colour',
    'color',
  ],
  // The portal master (ADR-0025): no goals or nudges shipped, and its automations ship off;
  // reads are auto and writes ask, until the owner says otherwise.
  master: defineMaster({}),
})
