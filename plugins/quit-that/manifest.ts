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
  // A Hue button press can start a check-in (#512): it hears the lights portal's button event and
  // lists its sensors for the automation's setting, and reaches nothing else of Hue.
  listens: ['hue.buttonPressed'],
  uses: ['hue.sensors'],
  // The portal master (ADR-0025): no goals or nudges; reads are auto and writes ask, until the
  // owner says otherwise, so quit-that.startCheckIn needs the owner's Auto for a one-press check-in.
  master: defineMaster({}),
})
