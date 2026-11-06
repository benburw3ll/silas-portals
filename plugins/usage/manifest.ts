import { defineManifest, SDK_API_VERSION } from '@silas/sdk'

export const manifest = defineManifest({
  id: 'usage',
  name: 'Usage',
  version: '0.1.0',
  description: 'Claude and Codex plan limits left, and Claude API spend against the caps.',
  apiVersion: SDK_API_VERSION,
  keywords: ['spend', 'spent', 'cost', 'budget', 'plan limit', 'claude', 'codex', 'tokens'],
})
