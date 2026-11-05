import { defineManifest, SDK_API_VERSION } from '@widgetbutler/sdk'

export const manifest = defineManifest({
  id: 'meal',
  name: 'Meal',
  version: '0.1.0',
  description:
    "The coach's meal plan, the daily food checklist, supplement and medication pins, and adherence.",
  apiVersion: SDK_API_VERSION,
  // Ports v0.1's meal widget (ADR-0012): shadow mode until `cli plugins mode meal write`.
  replaces: {
    widget: 'meal',
    actions: [
      'meal_today',
      'meal_plan',
      'meal_check',
      'meal_edit_plan',
      'meal_end_day',
      'meal_ask',
    ],
  },
})
