import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'

export const manifest = defineManifest({
  id: 'weight',
  name: 'Weight',
  version: '0.1.0',
  description:
    'Daily scale weigh-ins: current weight and its changes, the daily trend with a 7-day average, weekly averages and a logging streak.',
  apiVersion: SDK_API_VERSION,
  // The orb's scale and the 30-day trend (#388): plugins/weight/glance.ts builds it.
  scene: { glyph: 'scale', glance: [{ id: 'trend', label: '30-day trend', shape: 'graph' }] },
  keywords: ['weigh', 'weigh in', 'scale', 'kg', 'lb', 'lbs', 'pounds', 'kilos'],
  // The portal master (ADR-0025): no goals, nudges or automations shipped; reads are auto and
  // writes ask, until the owner says otherwise.
  master: defineMaster({}),
})
