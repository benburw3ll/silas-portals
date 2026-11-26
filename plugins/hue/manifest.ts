import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'

export const manifest = defineManifest({
  id: 'hue',
  name: 'Hue',
  version: '0.1.0',
  description:
    'Smart lights: rooms, lamps, brightness, scenes, colours and AI moods, with how long each room has been on.',
  apiVersion: SDK_API_VERSION,
  // Wide: the studio, from a 640 px body.
  sizes: { compact: { width: 380 }, wide: { width: 680, height: 800 }, tile: 1 },
  // Its own line first, the default (#1272): how many lights are on (server/glance.ts), so a home
  // with every light off isn't "No data yet". Then the Lights card (ADR-0032): every room with
  // its switch and an all-lights power button, drawn by ui/index.tsx's `cards.rooms` in a slot
  // window, which the owner picks in the hub.
  scene: {
    glyph: 'lamp',
    glance: [
      { id: 'line', label: 'At a glance', shape: 'line' },
      { id: 'rooms', label: 'Room switches', shape: 'card' },
    ],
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
  // Core's owner actions on light rules (ADR-0068 decision 4), which only its body calls, on the
  // owner's click: check, save, switch and delete a rule whose calls are its own actions, and
  // list them. Their `may` lives in this master, shipped at auto; Never stops them.
  uses: [
    'automations.checkOwn',
    'automations.saveOwn',
    'automations.switchOwn',
    'automations.removeOwn',
    'automations.ownFor',
  ],
  // The portal master (ADR-0025): no goals or nudges shipped, and its automations ship off;
  // reads are auto and writes ask, until the owner says otherwise.
  master: defineMaster({}),
})
