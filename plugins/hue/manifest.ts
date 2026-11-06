import { defineManifest, SDK_API_VERSION } from '@silas/sdk'

export const manifest = defineManifest({
  id: 'hue',
  name: 'Hue',
  version: '0.1.0',
  description:
    'Smart lights: rooms, lamps, brightness, scenes, colours and AI moods, with how long each room has been on.',
  apiVersion: SDK_API_VERSION,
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
})
