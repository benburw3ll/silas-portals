import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'

export const manifest = defineManifest({
  id: 'whoop',
  name: 'WHOOP',
  version: '0.1.0',
  description:
    "Recovery, strain and sleep from WHOOP's developer API (v2), with HRV, resting heart rate and a 7-day chart.",
  apiVersion: SDK_API_VERSION,
  scene: { glyph: 'band' },
  keywords: ['recovery', 'strain', 'sleep', 'slept', 'hrv', 'heart rate', 'workout'],
  // WHOOP's registered redirect URI, http://localhost:8767/callback (ADR-0016).
  callbackPorts: [8767],
  // The portal master (ADR-0025): no goals, nudges or automations shipped; reads are auto and
  // writes ask, until the owner says otherwise.
  master: defineMaster({}),
})
