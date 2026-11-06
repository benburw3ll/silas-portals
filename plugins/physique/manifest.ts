import { defineManifest, SDK_API_VERSION } from '@silas/sdk'

export const manifest = defineManifest({
  id: 'physique',
  name: 'Physique',
  version: '0.1.0',
  description: 'Progress photo check-ins with an AI review and scores, plus an inspiration board.',
  apiVersion: SDK_API_VERSION,
  keywords: ['progress photo', 'body', 'inspiration', 'pose'],
})
