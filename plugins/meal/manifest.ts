import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'

export const manifest = defineManifest({
  id: 'meal',
  name: 'Meal',
  version: '0.1.0',
  description:
    "The coach's meal plan, the daily food checklist, supplement and medication pins, and adherence.",
  apiVersion: SDK_API_VERSION,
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
  master: defineMaster({}),
})
