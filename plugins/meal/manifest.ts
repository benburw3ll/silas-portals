import { defineManifest, SDK_API_VERSION } from '@silas/sdk'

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
})
