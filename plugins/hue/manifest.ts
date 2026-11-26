import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'

export const manifest = defineManifest({
  id: 'hue',
  name: 'Hue',
  version: '0.1.0',
  description:
    'Smart lights: rooms, lamps, brightness, scenes, colours and AI moods, with how long each room has been on.',
  apiVersion: SDK_API_VERSION,
  // The Lights card (ADR-0032): every room with its switch and an all-lights power button, drawn
  // by ui/index.tsx's `cards.rooms` in a slot window. The owner picks it in the hub; the free
  // line stays the default.
  scene: {
    glyph: 'lamp',
    glance: [{ id: 'rooms', label: 'Room switches', shape: 'card' }],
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
