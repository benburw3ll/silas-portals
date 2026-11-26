import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'

export const manifest = defineManifest({
  id: 'ring',
  name: 'Ring',
  version: '0.1.0',
  description:
    'Ring doorbell: the latest snapshot, recent events and their clips, live view over WebRTC, and doorbell, person and motion alerts.',
  apiVersion: SDK_API_VERSION,
  // Wide: the large live view, 640 px.
  sizes: { compact: { width: 380 }, wide: { width: 680, height: 800 }, tile: 1 },
  // The orb's door and the latest still (#388): plugins/ring/glance.ts builds it.
  scene: { glyph: 'door', glance: [{ id: 'still', label: 'Latest still', shape: 'still' }] },
  keywords: ['doorbell', 'door', 'camera', 'snapshot', 'motion', 'live view', 'visitor', 'package'],
  experimental:
    'Ring has no public API: this plugin uses ring-client-api, an unofficial client, which can stop working whenever Ring changes theirs.',
  // Hue's actions its default automation calls and lists rooms from (#160), through core only.
  uses: ['hue.lightFor', 'hue.rooms'],
  // The portal master (ADR-0025): no goals or nudges shipped, and its one automation ships off;
  // reads are auto and writes ask, until the owner says otherwise.
  master: defineMaster({}),
})
