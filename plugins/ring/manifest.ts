import { defineManifest, SDK_API_VERSION } from '@widgetbutler/sdk'

export const manifest = defineManifest({
  id: 'ring',
  name: 'Ring',
  version: '0.1.0',
  description:
    'Ring doorbell: the latest snapshot, recent events and their clips, live view over WebRTC, and doorbell, person and motion alerts.',
  apiVersion: SDK_API_VERSION,
  // Ports v0.1's Ring widget and its Ring server (ADR-0012): shadow mode until
  // `cli plugins mode ring write`. In shadow it reads v0.1's server on 127.0.0.1:8765 and never
  // runs a Ring client of its own, because Ring's refresh token rotates (ADR-0017).
  replaces: { widget: 'ring', actions: ['ring_events', 'ring_snapshot'] },
  experimental:
    'Ring has no public API: this plugin uses ring-client-api, an unofficial client, which can stop working whenever Ring changes theirs.',
})
