import { defineManifest, SDK_API_VERSION } from '@widgetbutler/sdk'

export const manifest = defineManifest({
  id: 'physique',
  name: 'Physique',
  version: '0.1.0',
  description: 'Progress photo check-ins with an AI review and scores, plus an inspiration board.',
  apiVersion: SDK_API_VERSION,
  // Ports v0.1's Physique widget (ADR-0012): shadow mode until `cli plugins mode physique write`.
  replaces: { widget: 'physique', actions: ['physique_checkins'] },
})
