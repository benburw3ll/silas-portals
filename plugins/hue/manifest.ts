import { defineManifest, SDK_API_VERSION } from '@widgetbutler/sdk'

export const manifest = defineManifest({
  id: 'hue',
  name: 'Hue',
  version: '0.1.0',
  description:
    'Smart lights: rooms, lamps, brightness, scenes, colours and AI moods, with how long each room has been on.',
  apiVersion: SDK_API_VERSION,
  // Ports v0.1's Hue widget (ADR-0012): shadow mode until `cli plugins mode hue write`.
  replaces: { widget: 'hue', actions: ['hue_status', 'hue_set', 'hue_mood'] },
})
