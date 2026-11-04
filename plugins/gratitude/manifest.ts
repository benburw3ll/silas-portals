import { defineManifest, SDK_API_VERSION } from '@widgetbutler/sdk'

export const manifest = defineManifest({
  id: 'gratitude',
  name: 'Gratitude',
  version: '0.1.0',
  description:
    'A daily gratitude journal: three entries a day with AI-written prompts, and an AI reflection on the journey so far.',
  apiVersion: SDK_API_VERSION,
  // Ports v0.1's gratitude widget (ADR-0012): shadow mode until `cli plugins mode gratitude write`.
  replaces: { widget: 'gratitude', actions: ['gratitude_entries', 'gratitude_add'] },
})
