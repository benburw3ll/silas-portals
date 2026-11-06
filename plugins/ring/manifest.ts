import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'

export const manifest = defineManifest({
  id: 'ring',
  name: 'Ring',
  version: '0.1.0',
  description:
    'Ring doorbell: the latest snapshot, recent events and their clips, live view over WebRTC, and doorbell, person and motion alerts.',
  apiVersion: SDK_API_VERSION,
  keywords: ['doorbell', 'door', 'camera', 'snapshot', 'motion', 'live view', 'visitor', 'package'],
  experimental:
    'Ring has no public API: this plugin uses ring-client-api, an unofficial client, which can stop working whenever Ring changes theirs.',
  // The portal master (ADR-0025): no goals, nudges or automations shipped; reads are auto and
  // writes ask, until the owner says otherwise.
  master: defineMaster({}),
})
