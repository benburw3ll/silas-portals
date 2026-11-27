import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'

export const manifest = defineManifest({
  id: 'presence',
  name: 'Presence',
  version: '0.1.0',
  description: 'Whether the owner is home, from a named device seen on the home network.',
  apiVersion: SDK_API_VERSION,
  sizes: { compact: { width: 340 }, wide: { width: 656, height: 760 }, tile: 1 },
  keywords: ['home', 'away'],
  scene: { glyph: 'house' },
  master: defineMaster({
    knows: {
      catalog: ['Home or away and since when, read with presence.status: no place or device.'],
    },
    // A sense (ADR-0036): what is kept, the pause, the delete and the settings are the owner's
    // alone, in the widget. Never: no automation, portal or nudge may call them (the host's guard).
    may: {
      // Silas's one read (#1083): home or away, since when, and the pause.
      'presence.status': 'auto',
      'presence.kept': 'never',
      'presence.setPaused': 'never',
      'presence.setSettings': 'never',
      'presence.forget': 'never',
      // The places are the owner's settings (ADR-0036 decision 5): no other caller reads them.
      'presence.places': 'never',
      'presence.savePlace': 'never',
      'presence.deletePlace': 'never',
    },
  }),
  // Off in every home until the owner switches it on (ADR-0036 decision 1).
  offByDefault: true,
})
