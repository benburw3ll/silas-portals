import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'

export const manifest = defineManifest({
  id: 'github',
  name: 'GitHub',
  version: '0.1.0',
  description: "Watches the owner's GitHub: runners online and pull requests by repository.",
  apiVersion: SDK_API_VERSION,
  // Its 640 px frame is wider than the pane holds; wide, its kept layout (760 px).
  sizes: { compact: { width: 656 }, wide: { width: 820, height: 800 }, tile: 1 },
  // It talks to api.github.com: off until the owner switches it on (the hub's Portals page).
  offByDefault: true,
  keywords: ['pull request', 'pr', 'runner', 'ci', 'repo'],
  // Its own line (#388): the open pull requests, what is failing and the runners online.
  scene: { glyph: 'generic', glance: [{ id: 'pulls', label: 'Pull requests', shape: 'line' }] },
  // Kept open on the desktop it may be larger than the console's pane (ADR-0046): a wide list,
  // 760 wide inside the frame's 60 of padding, and tall.
  kept: { width: 820, height: 880 },
  // The portal master (ADR-0025): what it knows, and reads that run without asking. No wants,
  // nudges or automations: it watches, and the owner decides what to do about it.
  master: defineMaster({
    knows: {
      catalog: [
        'Open pull requests of the watched repositories: title, number, branch, author and age',
        "Each open pull request's checks, summed up as passing, failing, running or none",
        'Pull requests merged in the last 24 hours',
        "Each watched repository's self-hosted runners: online, busy and in all",
        'Which repositories it watches: the chosen ones, or the account’s recently pushed ones',
      ],
    },
    may: { 'github.status': 'auto' },
  }),
})
