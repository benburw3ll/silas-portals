import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'

export const manifest = defineManifest({
  id: 'github',
  name: 'GitHub',
  version: '0.1.0',
  description:
    "Watches the owner's GitHub: pull requests and runners by repository, and every repository's board of milestones and issues.",
  apiVersion: SDK_API_VERSION,
  // Compact: Board's lane columns at their readable width, scrolling sideways by column in the
  // pane (apps/ui/e2e/github.spec.ts measures both views). Wide: the repositories' pull requests
  // in two columns, and every lane column of the Board side by side (#1305); tall, for a lane's
  // every card.
  sizes: { compact: { width: 600 }, wide: { width: 1024, height: 1000 }, tile: 1 },
  // It talks to api.github.com: off until the owner switches it on (the hub's Portals page).
  offByDefault: true,
  keywords: [
    'pull request',
    'pr',
    'runner',
    'ci',
    'repo',
    'board',
    'milestone',
    'issue',
    'priority',
  ],
  // Its own line (#388): the open pull requests and how many are failing, drafts left out.
  scene: { glyph: 'branch', glance: [{ id: 'pulls', label: 'Pull requests', shape: 'line' }] },
  // Kept open on the desktop it may be larger than the console's pane (ADR-0046): a wide list,
  // 760 wide inside the frame's 60 of padding, and tall.
  kept: { width: 820, height: 880 },
  // One press from the console to the board (#1249): the row's key opens the body on Board.
  railKey: { label: 'Board', view: 'board' },
  // The portal master (ADR-0025): what it knows, and reads that run without asking. A move on a
  // board asks (ADR-0067). No wants, nudges or automations: it watches and moves what the owner
  // says, and the owner decides what to do about it.
  master: defineMaster({
    knows: {
      catalog: [
        'Open pull requests of the watched repositories: title, number, branch, author and age',
        "Each open pull request's checks, summed up as passing, failing, running or none",
        'Pull requests merged in the last 24 hours',
        "Each watched repository's self-hosted runners: online, busy and in all",
        'Each runner by name, busy, idle or offline, and the job a busy one runs now: read from GitHub only when asked',
        'Which repositories it watches: the chosen ones, or the account’s recently pushed ones',
        'Every repository’s board: its lanes, and its milestones in build order with issues closed and in all',
        'A milestone’s issues in their order: number, title, open or closed; Silas never reads an issue’s text',
        'AI summaries of a milestone’s open issues, made on the owner’s press for the board’s panel only, never for Silas',
        'Which milestones and issues wait on the owner',
      ],
    },
    may: {
      'github.status': 'auto',
      'github.runners': 'auto',
      'github.boards': 'auto',
      'github.board': 'auto',
      'github.moveCard': 'ask',
      'github.moveIssue': 'ask',
    },
  }),
})
