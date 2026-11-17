import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'

export const manifest = defineManifest({
  id: 'meal',
  name: 'Meal',
  version: '0.1.0',
  description:
    "The coach's meal plan, the daily food checklist, supplement and medication pins, and adherence.",
  apiVersion: SDK_API_VERSION,
  // The orb's dish and the day's next check (#388): plugins/meal/glance.ts builds it.
  scene: { glyph: 'dish', glance: [{ id: 'next', label: 'Next check', shape: 'due' }] },
  keywords: [
    'food',
    'eat',
    'ate',
    'eaten',
    'breakfast',
    'lunch',
    'dinner',
    'snack',
    'diet',
    'supplement',
    'medication',
    'meds',
    'pill',
    'checklist',
  ],
  // The portal master (ADR-0025): no goals, nudges or automations shipped; reads are auto and
  // writes ask, until the owner says otherwise.
  // One question when a portal used most days goes quiet (#513).
  master: defineMaster({ learns: { memory: false, outcomes: [], quiet: true } }),
})
