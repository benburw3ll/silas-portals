import { defineManifest, SDK_API_VERSION } from '@silas/sdk'

export const manifest = defineManifest({
  id: 'weight',
  name: 'Weight',
  version: '0.1.0',
  description:
    'Daily scale weigh-ins: current weight and its changes, the daily trend with a 7-day average, weekly averages and a logging streak.',
  apiVersion: SDK_API_VERSION,
  keywords: ['weigh', 'weigh in', 'scale', 'kg', 'lb', 'lbs', 'pounds', 'kilos'],
})
