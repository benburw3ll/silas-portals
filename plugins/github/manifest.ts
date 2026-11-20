import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'

export const manifest = defineManifest({
  id: 'github',
  name: 'GitHub',
  version: '0.1.0',
  description: "Watches the owner's GitHub: runners online and pull requests by repository.",
  apiVersion: SDK_API_VERSION,
  // It talks to api.github.com: off until the owner switches it on (the hub's Portals page).
  offByDefault: true,
  keywords: ['pull request', 'pr', 'runner', 'ci', 'repo'],
  scene: { glyph: 'generic' },
  // Kept open on the desktop it may be larger than the console's pane (ADR-0045): a wide list.
  kept: { width: 760, height: 860 },
  // The portal master (ADR-0025): the server lane fills in knows, may and learns.
  master: defineMaster({}),
})
