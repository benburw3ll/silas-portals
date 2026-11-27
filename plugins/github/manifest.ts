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
      // The data catalog (#106): all general. The pull requests and the write log feed the daily
      // line and the knows hook, not an action.
      data: [
        {
          name: 'github_snapshot',
          kind: 'table',
          about:
            'The last look at GitHub: pull requests, checks and runners, and how the look went',
          granularity: 'latest',
          class: 'general',
          readBy: ['github.status', 'github.runners'],
        },
        {
          name: 'github_settings',
          kind: 'table',
          about: 'Which repositories it watches, and the words a board is found by',
          granularity: 'latest',
          class: 'general',
          readBy: ['github.status'],
        },
        {
          name: 'github_etags',
          kind: 'table',
          about: "GitHub's answers by address with their ETags, so a repeat look costs no call",
          granularity: 'latest',
          class: 'general',
          readBy: ['github.runners'],
        },
        {
          name: 'github_pulls',
          kind: 'table',
          about: 'Each pull request seen: its checks, and when it opened and merged',
          granularity: 'moment',
          class: 'general',
          readBy: [],
        },
        {
          name: 'github_boards',
          kind: 'table',
          about: "Each repository's board: its lanes, open milestones and what waits on the owner",
          granularity: 'latest',
          class: 'general',
          readBy: ['github.boards', 'github.board', 'github.moveCard'],
        },
        {
          name: 'github_board_cards',
          kind: 'table',
          about:
            'Each milestone card on a board: code, name, lane, place, and issues closed and in all',
          granularity: 'latest',
          class: 'general',
          readBy: ['github.boards', 'github.board', 'github.moveCard'],
        },
        {
          name: 'github_board_issues',
          kind: 'table',
          about: 'The issues read under a card: number, title, open or closed, and their place',
          granularity: 'latest',
          class: 'general',
          readBy: ['github.board', 'github.moveIssue'],
        },
        {
          name: 'github_issue_summaries',
          kind: 'table',
          about: "AI summaries of a card's open issues, for the board's panel only",
          granularity: 'latest',
          class: 'general',
          readBy: ['github.issueSummaries'],
        },
        {
          name: 'github_writes',
          kind: 'table',
          about:
            'Each move or delete on a board: kind, repository, number and outcome, never a title',
          granularity: 'moment',
          class: 'general',
          readBy: [],
        },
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
