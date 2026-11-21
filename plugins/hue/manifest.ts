import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'

export const manifest = defineManifest({
  id: 'hue',
  name: 'Hue',
  version: '0.1.0',
  description:
    'Smart lights: rooms, lamps, brightness, scenes, colours and AI moods, with how long each room has been on.',
  apiVersion: SDK_API_VERSION,
  // The Lights card (ADR-0032): the lights on per room and one all-lights switch, drawn by
  // ui/index.tsx's `cards.rooms` in a slot window. The owner picks it in the hub; the free line
  // stays the default.
  scene: {
    glyph: 'lamp',
    glance: [{ id: 'rooms', label: 'Lights on, with an all-off switch', shape: 'card' }],
  },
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
