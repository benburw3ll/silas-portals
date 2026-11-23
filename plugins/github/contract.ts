// GitHub's public contract: what its widget, the assistant and HTTP callers see. No server
// code here, so the widget imports it too. Names are public: once released, renaming an action
// or event needs an alias. Silas picks its tools by their descriptions, and fills their inputs
// from each field's .describe(): say what an action returns or changes, and when to use it.
import { defineAction, defineEvent } from '@silas/sdk'
import { z } from 'zod'

/** A repository as GitHub names it, "<account>/<name>". */
export const RepoName = z
  .string()
  .regex(/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/)
  .describe('A repository as "<account>/<name>".')

/** A link the body opens in the browser: always a page on github.com. */
const GitHubUrl = z
  .url()
  .regex(/^https:\/\/github\.com\//)
  .max(400)

/** A pull request's checks, summed up: any failed run is failing; else any not done is running. */
export const Checks = z.enum(['passing', 'failing', 'running', 'none'])
export type Checks = z.infer<typeof Checks>

/** One pull request, open or merged in the last day. Text is GitHub's, cut to its limit. */
export const Pull = z.object({
  number: z.int().min(1),
  title: z.string().max(300),
  url: GitHubUrl,
  /** The head branch's name. */
  branch: z.string().max(255),
  draft: z.boolean(),
  /** The author's login. */
  author: z.string().max(100),
  /** The first plain line of its description (headings, markup and comments left out), or "". */
  summary: z.string().max(240),
  checks: Checks,
  openedAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  /** When it merged; null while open. */
  mergedAt: z.iso.datetime().nullable(),
})
export type Pull = z.infer<typeof Pull>

/** A repository's self-hosted runners: how many, how many online, how many on a job now. */
export const Runners = z.object({
  total: z.int().min(0),
  online: z.int().min(0),
  busy: z.int().min(0),
})
export type Runners = z.infer<typeof Runners>

/** One watched repository and what the body shows of it. */
export const Repo = z.object({
  name: RepoName,
  url: GitHubUrl,
  /** Its runners; null when the token may not read them (GitHub answers 403 or 404). */
  runners: Runners.nullable(),
  /** Its open pull requests, newest activity first. */
  open: z.array(Pull),
  /** Its pull requests merged in the last 24 hours, newest first. */
  merged: z.array(Pull),
})
export type Repo = z.infer<typeof Repo>

/** The portal's settings: which repositories it watches. */
export const Settings = z.object({
  repos: z
    .array(RepoName)
    .max(20)
    .describe(
      'Repositories to watch. Empty: every repository of the account the token belongs to that was pushed to in the last 14 days, at most 12.',
    ),
})
export type Settings = z.infer<typeof Settings>

/** What the body, the tile and Silas read: the last look at GitHub. */
export const Snapshot = z.object({
  /** The token's account; null before the first look. */
  account: z.string().max(100).nullable(),
  /** Watched repositories: those with open pull requests first, then by latest activity. */
  repos: z.array(Repo),
  totals: z.object({
    open: z.int().min(0),
    failing: z.int().min(0),
    merged: z.int().min(0),
    runnersOnline: z.int().min(0),
    runnersTotal: z.int().min(0),
    runnersBusy: z.int().min(0),
  }),
  /** When GitHub last answered; null before the first look. */
  checkedAt: z.iso.datetime().nullable(),
  /** The last look's failure in plain words ("GitHub refused the token."), or null. */
  error: z.string().max(200).nullable(),
  /** API calls left this hour, from GitHub's last answer; null before the first. */
  callsLeft: z.int().min(0).nullable(),
  settings: Settings,
})
export type Snapshot = z.infer<typeof Snapshot>

export const status = defineAction({
  name: 'github.status',
  label: 'Show GitHub',
  description:
    "The owner's GitHub as last seen: each watched repository's open pull requests (title, number, branch, checks, age, first line of the description), the ones merged in the last day, and its self-hosted runners online, busy and in all. Call it when the owner asks what the pull requests are, what got merged, whether CI is passing or whether the runners are up.",
  outside: true,
  input: z.object({}),
  output: Snapshot,
})

export const refresh = defineAction({
  name: 'github.refresh',
  label: 'Look again now',
  description:
    'Asks GitHub again now instead of waiting for the next minute, and returns what it found. The widget calls it; Silas reads github_status instead.',
  outside: true,
  input: z.object({}),
  output: Snapshot,
  mutates: true,
  tool: false,
})

export const setSettings = defineAction({
  name: 'github.setSettings',
  label: 'Choose the repositories',
  description:
    'Sets which repositories the GitHub portal watches; an empty list watches the recently pushed ones. The widget calls it.',
  outside: true,
  input: Settings,
  output: Snapshot,
  mutates: true,
  tool: false,
})

/** For the portal's own widget: the whole snapshot after every look. */
export const updated = defineEvent({
  topic: 'github.updated',
  description: 'Sent after every look at GitHub, with what the body shows.',
  payload: Snapshot,
})

// Named events (ADR-0026): what happened, for other portals, automations and nudges. Counts and
// times only: never a repository's name, a title or a login.

export const checksFailed = defineEvent({
  topic: 'github.checksFailed',
  description:
    "Sent once when an open pull request's checks turn to failing, with its number and how many open pull requests are failing now.",
  payload: z.object({ number: z.int().min(1), failing: z.int().min(1), at: z.iso.datetime() }),
  retain: false,
})

export const pullMerged = defineEvent({
  topic: 'github.pullMerged',
  description: 'Sent once for each pull request seen merged, with its number and the day’s count.',
  payload: z.object({ number: z.int().min(1), today: z.int().min(1), at: z.iso.datetime() }),
  retain: false,
})

export const runnersChanged = defineEvent({
  topic: 'github.runnersChanged',
  description:
    'Sent when the number of self-hosted runners online changes, with how many are online and in all across the watched repositories.',
  payload: z.object({
    online: z.int().min(0),
    total: z.int().min(0),
    at: z.iso.datetime(),
  }),
  retain: false,
})
