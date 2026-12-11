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

/**
 * A pull request that counts as failing: its checks fail and it is no draft. A parked draft's
 * failing checks never count or turn GitHub red (the owner, 2026-11-27); its row still shows
 * them, marked as a draft.
 */
export const countsAsFailing = (p: Pick<Pull, 'checks' | 'draft'>): boolean =>
  p.checks === 'failing' && !p.draft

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

/** The words a board is found by: the owner's own conventions on GitHub, with their defaults. */
const cardLabel = z
  .string()
  .min(1)
  .max(50)
  .describe('The label that marks an issue as a milestone card on a board.')
const laneField = z
  .string()
  .min(1)
  .max(50)
  .describe(
    "The Project field whose options are a board's lanes. A Project without it uses Status.",
  )
const waitingStatus = z
  .string()
  .max(50)
  .describe(
    'An issue whose Status on the Project starts with this word waits on the owner. Empty marks none.',
  )
const watched = z
  .array(RepoName)
  .max(20)
  .describe(
    'Repositories to watch. Empty: every repository of the account the token belongs to that was pushed to in the last 14 days, at most 12.',
  )

/** The portal's settings: which repositories it watches, and the words a board is found by. */
export const Settings = z.object({
  repos: watched,
  cardLabel: cardLabel.default('milestone card'),
  laneField: laneField.default('Lane'),
  waitingStatus: waitingStatus.default('Needs'),
})
export type Settings = z.infer<typeof Settings>

/** A change to the settings: the repositories, and any of the board's words; one left out stays. */
export const SettingsChange = z.object({
  repos: watched,
  cardLabel: cardLabel.optional(),
  laneField: laneField.optional(),
  waitingStatus: waitingStatus.optional(),
})
export type SettingsChange = z.infer<typeof SettingsChange>

/** The stored token's kind. Only a classic token reaches a board (ADR-0067). */
export const TokenKind = z.enum(['classic', 'fine-grained', 'unknown'])
export type TokenKind = z.infer<typeof TokenKind>

/** The scope a classic token needs to read and move a board's cards, and the one for issues. */
export const BOARD_SCOPE = 'project'
export const ISSUE_SCOPE = 'repo'
/** GitHub's new-token page with both scopes ticked and the note filled in: set-up's first step. */
export const NEW_TOKEN_URL =
  'https://github.com/settings/tokens/new?scopes=project,repo&description=Silas%20Portals'

/** What the body, the tile and Silas read: the last look at GitHub. */
export const Snapshot = z.object({
  /** The token's account; null before the first look. */
  account: z.string().max(100).nullable(),
  /** Watched repositories: those with open pull requests first, then by latest activity. */
  repos: z.array(Repo),
  totals: z.object({
    open: z.int().min(0),
    /** Open pull requests whose checks fail, drafts left out (`countsAsFailing`). */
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
  /**
   * The stored token's kind, from GitHub's last answer to `GET /user` (ADR-0067): classic when
   * it sent `X-OAuth-Scopes`, fine-grained when it sent none, unknown before the first look.
   */
  tokenKind: TokenKind.default('unknown'),
  /** A classic token's scopes as GitHub lists them, such as "repo" and "project"; else empty. */
  scopes: z.array(z.string().max(60)).max(40).default([]),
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
    'Sets which repositories the GitHub portal watches; an empty list watches the recently pushed ones. It can also set the words a board is found by; one left out stays as it is. The widget calls it.',
  outside: true,
  input: SettingsChange,
  output: Snapshot,
  mutates: true,
  tool: false,
})

// ---------------------------------------------------------------------------------------------
// The board (O38, ADR-0067): every repository that has a board on one of the owner's GitHub
// Projects. A board's lanes are the options of the Project's lane field; its cards are the
// issues labelled as milestone cards, in the Project's own order, which is the build order.
// Titles are GitHub's text, cut to their limit; a body is never here.

/** The most cards a board gives, issues a milestone gives, and boards in all. */
export const MAX_BOARDS = 30
export const MAX_CARDS = 200
export const MAX_ISSUES = 50
export const TITLE_CHARS = 200

/** One lane of a board: an option of the Project's lane field, in the field's order. */
export const BoardLane = z.object({
  /** The option's id on the Project. */
  id: z.string().min(1).max(100),
  /** Its name as the board shows it. */
  name: z.string().max(100),
  /** The Done lane: read-only, since a milestone gets there by closing. */
  done: z.boolean(),
  /** Whether the rail starts it folded (Later and Done). */
  folded: z.boolean(),
})
export type BoardLane = z.infer<typeof BoardLane>

/** One milestone card on a board. */
export const BoardCard = z.object({
  /** The card's own issue number in its repository: what a move names it by. */
  number: z.int().min(1),
  /** The milestone's short code, such as "O12"; null for a card without one. */
  code: z.string().max(12).nullable(),
  /** The milestone's name without its code. */
  title: z.string().max(TITLE_CHARS),
  /** The GitHub milestone it stands for; null for the findings card (open bugs with none). */
  milestone: z.int().min(1).nullable(),
  /** Its lane's id; null when the card has no lane yet. */
  lane: z.string().max(100).nullable(),
  /** Its issues: how many are closed, and how many there are. */
  closed: z.int().min(0),
  total: z.int().min(0),
  /** Whether any of its issues waits on the owner. */
  waitsOnOwner: z.boolean(),
  /** When the milestone is due; null without a due date. */
  dueOn: z.iso.datetime().nullable(),
})
export type BoardCard = z.infer<typeof BoardCard>

/** One repository's board. */
export const Board = z.object({
  repo: RepoName,
  /** The lanes in the field's order. */
  lanes: z.array(BoardLane).max(20),
  /** The cards in the Project's order (the build order), every lane together. */
  cards: z.array(BoardCard).max(MAX_CARDS),
  /** Whether anything on this board waits on the owner. */
  waitsOnOwner: z.boolean(),
  /** Why the last read of this board failed, in plain words, or null. */
  error: z.string().max(200).nullable(),
})
export type Board = z.infer<typeof Board>

/**
 * Whether the stored token can read boards (ADR-0067): `needs-classic` for a fine-grained token,
 * `needs-project` for a classic one without the project scope, `unknown` before the first look.
 */
export const BoardAccess = z.enum(['ready', 'needs-classic', 'needs-project', 'unknown'])
export type BoardAccess = z.infer<typeof BoardAccess>

/** Every board, as last read. */
export const Boards = z.object({
  /** One per repository with a board, in the order the Projects give them. */
  boards: z.array(Board).max(MAX_BOARDS),
  access: BoardAccess,
  /** When the boards were last read; null before the first read. */
  checkedAt: z.iso.datetime().nullable(),
  /** Why the last read failed as a whole, in plain words, or null. */
  error: z.string().max(200).nullable(),
})
export type Boards = z.infer<typeof Boards>

/** One of a repository's open milestones: where "Move to" can send an issue. */
export const MilestoneRef = z.object({
  number: z.int().min(1),
  code: z.string().max(12).nullable(),
  title: z.string().max(TITLE_CHARS),
})
export type MilestoneRef = z.infer<typeof MilestoneRef>

/** One issue under a milestone card. */
export const BoardIssue = z.object({
  number: z.int().min(1),
  title: z.string().max(TITLE_CHARS),
  open: z.boolean(),
  openedAt: z.iso.datetime(),
  waitsOnOwner: z.boolean(),
  /** Whether it carries the `bug` label (#1307). Left out by a read from before the field. */
  bug: z.boolean().optional(),
  /**
   * When it last changed on GitHub (#1308): what a kept summary is compared with, to say it was
   * written before the issue's last change. Left out by a read from before the field.
   */
  updatedAt: z.iso.datetime().optional(),
  /**
   * Closed as not planned while still under its card (#1317): counted nowhere, and listed apart
   * after the closed ones. Left out for every other issue.
   */
  dropped: z.literal(true).optional(),
})
export type BoardIssue = z.infer<typeof BoardIssue>

/** One repository's board, and with a milestone picked, that milestone's issues. */
export const BoardView = z.object({
  repo: RepoName,
  lanes: z.array(BoardLane).max(20),
  /** Without a milestone or a card picked: every card in build order. With one: that card alone. */
  cards: z.array(BoardCard).max(MAX_CARDS),
  /** The repository's open milestones. */
  milestones: z.array(MilestoneRef).max(100),
  /**
   * With a milestone picked: its issues in the card's order, the open ones first, at most
   * MAX_ISSUES. Else empty.
   */
  issues: z.array(BoardIssue).max(MAX_ISSUES),
  /** How many issues the picked milestone has open and closed in all; 0 with none picked. */
  openIssues: z.int().min(0),
  closedIssues: z.int().min(0),
})
export type BoardView = z.infer<typeof BoardView>

/** What a move answers: what moved and where it sits now, in one plain line. */
export const Moved = z.object({ line: z.string().max(300) })
export type Moved = z.infer<typeof Moved>

/** The milestone page a card opens on GitHub; the card's own issue for the findings card. */
export const cardUrl = (repo: string, card: Pick<BoardCard, 'number' | 'milestone'>): string =>
  card.milestone === null
    ? `https://github.com/${repo}/issues/${String(card.number)}`
    : `https://github.com/${repo}/milestone/${String(card.milestone)}`

/** The page an issue opens on GitHub. */
export const issueUrl = (repo: string, number: number): string =>
  `https://github.com/${repo}/issues/${String(number)}`

const withDone = z
  .boolean()
  .default(false)
  .describe(
    'Whether to include the finished milestones in the Done lane. Leave it out unless the owner asks about finished ones.',
  )

export const boards = defineAction({
  name: 'github.boards',
  label: 'Show the boards',
  description:
    "Every repository's board as last read from the owner's GitHub Projects: its lanes in order, and in each lane the milestones in build order with their code, name, issues closed and in all, and whether anything waits on the owner. Call it when the owner asks what is next, what is being built, how a milestone is going, or about priorities across repositories. Reads the stored boards: no call to GitHub.",
  outside: true,
  input: z.object({ done: withDone }),
  output: Boards,
})

export const board = defineAction({
  name: 'github.board',
  label: 'Show one board',
  description:
    "One repository's board as last read: its lanes, its milestones in build order, and its open milestones. With a milestone or a card, that one's issues instead: number, title, open or closed, and whether each waits on the owner, at most 50, open ones first. Call it for what is next on one repository, or for the issues of one milestone; read the milestone an issue is in before moving that issue. Titles only, never an issue's text.",
  outside: true,
  input: z.object({
    repo: RepoName.describe(
      'The repository whose board to show, as "<account>/<name>", from github_boards.',
    ),
    milestone: z
      .int()
      .min(1)
      .optional()
      .describe(
        "A milestone's number on GitHub (a card's `milestone`), to list that milestone's issues. Leave it out for the board itself.",
      ),
    card: z
      .int()
      .min(1)
      .optional()
      .describe(
        "A card's `number`, to list that card's issues: the way to the findings card, which has no milestone. Give `milestone` or `card`, not both.",
      ),
    done: withDone,
  }),
  output: BoardView,
})

export const refreshBoards = defineAction({
  name: 'github.refreshBoards',
  label: 'Read the boards again',
  description:
    'Reads every board from GitHub again now instead of waiting for the next quarter hour, and returns them. The widget calls it; Silas reads github_boards instead.',
  outside: true,
  input: z.object({}),
  output: Boards,
  mutates: true,
  tool: false,
})

export const moveCard = defineAction({
  name: 'github.moveCard',
  label: 'Move a milestone on the board',
  description:
    "Moves one milestone card on a repository's board, on GitHub: to another lane, to another place in the build order, or both. Call it when the owner asks to move a milestone up or down, above or below another, or to another lane. Read the board first: every number comes from github_boards or github_board. It never creates, closes or renames anything, and the Done lane takes no moves.",
  outside: true,
  // Never from an automation (ADR-0067 decision 4): the owner's press, or Silas behind Run.
  automatable: false,
  mutates: true,
  input: z.object({
    repo: RepoName.describe('The repository whose board the card is on, as "<account>/<name>".'),
    card: z
      .int()
      .min(1)
      .describe("The card to move: its `number` from the board, not the milestone's."),
    lane: z
      .string()
      .min(1)
      .max(100)
      .optional()
      .describe(
        "The lane to move it to, by the lane's name on the board. Leave it out to keep its lane.",
      ),
    after: z
      .int()
      .min(1)
      .nullable()
      .optional()
      .describe(
        "The card it should sit right after, by that card's `number`; it must be in the lane the card ends up in. Null puts it first in that lane. To put it above a card, name the card before that one, or null when that one is first. Leave it out to change only the lane.",
      ),
  }),
  output: Moved,
})

export const moveIssue = defineAction({
  name: 'github.moveIssue',
  label: 'Move an issue on the board',
  description:
    "Moves one issue on a repository's board, on GitHub: to another open milestone, or to another place among its milestone's issues. Give `milestone` or `after`, not both. Call it when the owner asks to move an issue to another milestone, or up or down within its milestone. Read the issue's milestone with github_board first: the issue must be one that read listed. It never creates, closes or edits an issue.",
  outside: true,
  automatable: false,
  mutates: true,
  input: z.object({
    repo: RepoName.describe('The repository the issue is in, as "<account>/<name>".'),
    issue: z.int().min(1).describe("The issue's number."),
    milestone: z
      .int()
      .min(1)
      .optional()
      .describe(
        "The open milestone to move it to, by the milestone's number on GitHub (a card's `milestone`). Leave it out to keep its milestone.",
      ),
    after: z
      .int()
      .min(1)
      .nullable()
      .optional()
      .describe(
        'The issue it should sit right after under its own milestone, by number; null puts it first. Leave it out when moving it to another milestone.',
      ),
  }),
  output: Moved,
})

// ---------------------------------------------------------------------------------------------
// The board's deletes (#1309, ADR-0072): an issue closed as not planned, or a whole milestone
// gone. The owner's press in the body alone, after its "Are you sure?": never Silas (not tools,
// and refused when called), an automation, another portal or a job. Nothing is deleted for good
// but a milestone, and the portal edits no file of a repository.

/** What Delete issue did: the issue closed as not planned, out of its milestone and off its card. */
export const IssueDeleted = z.object({
  /** Issues this press closed as not planned: 1, or 0 for a press that only finished the rest. */
  closed: z.int().min(0).max(1),
  /**
   * What happened, in one plain line ("#14 is closed as not planned, out of O2 and off its
   * card."); when GitHub refused the second step, what is left and how to finish it.
   */
  line: z.string().max(300),
  /**
   * Whether it is still under its card on GitHub, so the card still counts it: GitHub refused
   * taking it off. The owner takes it off the card on GitHub: once the panel reads the card again
   * it is listed under Dropped, which no delete names.
   */
  onCard: z.boolean().optional(),
})
export type IssueDeleted = z.infer<typeof IssueDeleted>

/**
 * What Delete milestone did, and how far it got: its steps run in order (its open issues closed
 * as not planned, the milestone deleted, the card's own issue closed as not planned) and stop at
 * the first GitHub refuses. A second press does only what is left.
 */
export const MilestoneDeleted = z.object({
  /** The milestone's open issues this press closed as not planned. */
  closed: z.int().min(0),
  /** Its open issues still open after this press: those a stop left. */
  open: z.int().min(0),
  /** Whether the milestone is gone from GitHub now, by this press or an earlier one. */
  milestoneGone: z.boolean(),
  /** Whether the card's own issue is closed now, so the card is off the board. */
  cardClosed: z.boolean(),
  /** Every step done. False when GitHub refused one: `line` says how far it got and why. */
  finished: z.boolean(),
  line: z.string().max(300),
})
export type MilestoneDeleted = z.infer<typeof MilestoneDeleted>

export const deleteIssue = defineAction({
  name: 'github.deleteIssue',
  label: 'Delete an issue',
  description:
    "Closes one open issue of a repository's board as not planned, clears its milestone and takes it off its milestone's card, on GitHub; it can be reopened and put back there. Only the owner's press in the board's issues panel, after its Are you sure?: never Silas, an automation, another portal or a job.",
  outside: true,
  // The owner's press alone (ADR-0072 decision 2).
  automatable: false,
  mutates: true,
  risk: 'delete',
  input: z.object({
    repo: RepoName.describe('The repository the issue is in, as "<account>/<name>".'),
    issue: z
      .int()
      .min(1)
      .describe("The issue's number, one the board's issues panel lists under its card."),
  }),
  output: IssueDeleted,
  tool: false,
})

export const deleteMilestone = defineAction({
  name: 'github.deleteMilestone',
  label: 'Delete a milestone',
  description:
    "Deletes one milestone of a repository's board on GitHub, for good: closes its open issues as not planned, deletes the milestone, then closes the card's own issue as not planned so the card leaves the board. Its closed issues are not touched. Stops at the first step GitHub refuses and says how far it got; a second press finishes. Only the owner's press in the board, after its Are you sure?: never Silas, an automation, another portal or a job.",
  outside: true,
  automatable: false,
  mutates: true,
  risk: 'delete',
  // One call an open issue, then two more.
  timeoutMs: 120_000,
  input: z.object({
    repo: RepoName.describe('The repository whose board the card is on, as "<account>/<name>".'),
    card: z
      .int()
      .min(1)
      .describe(
        "The milestone's card: its `number` from the board, not the milestone's. The findings card has no milestone to delete.",
      ),
  }),
  output: MilestoneDeleted,
  tool: false,
})

// ---------------------------------------------------------------------------------------------
// The issues' summaries (#1308): one or two plain sentences an issue, written by AI only when the
// owner presses Summarize in the board's issues panel, and kept. A summary is model text made
// from an issue's title and body, which are outside text: it never rides on BoardIssue or
// github.board, never reaches Silas, GitHub or Telegram, and both actions are the panel's alone.

/** The most issues one AI call sends, the most of each body it sends, and a summary's length. */
export const SUMMARY_BATCH = 20
export const SUMMARY_BODY_CHARS = 4_000
export const SUMMARY_CHARS = 400

/** One kept summary, as plain text on one line. */
export const IssueSummary = z.object({
  number: z.int().min(1),
  summary: z.string().min(1).max(SUMMARY_CHARS),
  /**
   * The issue's `updatedAt` when the summary was written: a later `updatedAt` on the board's
   * issue means the summary was written before its last change.
   */
  issueUpdatedAt: z.iso.datetime(),
})
export type IssueSummary = z.infer<typeof IssueSummary>

export const issueSummaries = defineAction({
  name: 'github.issueSummaries',
  label: 'Show the issues’ summaries',
  description:
    "The summaries kept for some of a repository's issues, for the board's issues panel: one or two plain sentences an issue, with the issue's last change when each was written. Reads the portal's table only: no call to GitHub and no AI. The panel calls it.",
  outside: true,
  input: z.object({
    repo: RepoName.describe('The repository the issues are in, as "<account>/<name>".'),
    numbers: z
      .array(z.int().min(1))
      .min(1)
      .max(MAX_ISSUES)
      .describe("The issues' numbers, as the panel lists them under a card."),
  }),
  output: z.object({
    /** The kept ones among `numbers`, in their order; an issue with none is left out. */
    summaries: z.array(IssueSummary).max(MAX_ISSUES),
  }),
  tool: false,
})

export const summarizeIssues = defineAction({
  name: 'github.summarizeIssues',
  label: 'Summarize the issues with AI',
  description:
    "Writes one or two plain sentences with AI under each open issue of one milestone card that has no summary, or one written before the issue's last change, and keeps them for the board's issues panel. Reads that card's open issues and their text from GitHub; writes nothing to GitHub. Only the owner's press in the panel: never Silas, an automation or a job.",
  outside: true,
  // The owner's press alone (#1308): never an automation, a job, a refresh or the panel opening.
  automatable: false,
  mutates: true,
  // Up to three AI calls of 20 issues each, after GitHub's answer.
  timeoutMs: 120_000,
  input: z.object({
    repo: RepoName.describe('The repository whose board the card is on, as "<account>/<name>".'),
    card: z
      .int()
      .min(1)
      .describe(
        "The card whose open issues to summarize: its `number` from the board, not the milestone's.",
      ),
  }),
  output: z.object({
    /** How many issues went to the model: those with no summary, or one from before a change. */
    asked: z.int().min(0),
    /**
     * The summaries this press wrote, in the card's order. An issue the answer left out keeps
     * the one it had, which github.issueSummaries still gives.
     */
    summaries: z.array(IssueSummary).max(MAX_ISSUES),
  }),
  tool: false,
})

// ---------------------------------------------------------------------------------------------
// The runners one by one (the owner's finding, 2026-11-27): each runner's name and state from the
// look's own read of the runners, and for a busy one the job it runs, read from GitHub only when
// this is asked (the body's Runners view, or Silas), never on the poll. Nothing here is a failure:
// a runner not started is parked, and none of it reaches the tile, the daily line or a red state.

/** The most in-progress runs of a repository whose jobs one read looks through. */
export const MAX_RUNS = 3

/** A runner's state in a plain word: running a job, online and waiting for work, or not started. */
export const RunnerState = z.enum(['busy', 'idle', 'offline'])
export type RunnerState = z.infer<typeof RunnerState>

/** The job a busy runner runs now. GitHub's text, cut to its limit. */
export const RunnerJob = z.object({
  name: z.string().max(200).describe("The job's name, as its workflow names it."),
  workflow: z.string().max(200).describe("The workflow's name; empty when GitHub gave none."),
  branch: z
    .string()
    .max(255)
    .nullable()
    .describe('The branch the run is for; null when GitHub gave none.'),
  pull: z
    .int()
    .min(1)
    .nullable()
    .describe('The number of the pull request the run is for; null for a run on a branch alone.'),
  startedAt: z.iso.datetime().nullable().describe('When the job started; null when unsaid.'),
})
export type RunnerJob = z.infer<typeof RunnerJob>

/** One self-hosted runner. */
export const RunnerRow = z.object({
  name: z.string().max(100).describe("The runner's name as it is registered on GitHub."),
  state: RunnerState.describe(
    'busy: running a job now; idle: online and waiting for work; offline: registered but not started.',
  ),
  job: RunnerJob.nullable().describe(
    'For a busy runner, the job it runs now; null when it is idle or offline, or when the job could not be read.',
  ),
})
export type RunnerRow = z.infer<typeof RunnerRow>

/** One repository's runners. */
export const RepoRunners = z.object({
  repo: RepoName,
  runners: z.array(RunnerRow).max(100).describe("Its runners in GitHub's order, at least one."),
})
export type RepoRunners = z.infer<typeof RepoRunners>

/** Every runner of the watched repositories, and what the busy ones run. */
export const RunnerList = z.object({
  repos: z
    .array(RepoRunners)
    .max(20)
    .describe(
      'Each watched repository that has runners, in the order github_status gives the repositories. Empty when none has any.',
    ),
  checkedAt: z.iso
    .datetime()
    .nullable()
    .describe(
      "When the runners' names and states were read from GitHub: the portal's last look, as a rule under a minute old. Null before the first look.",
    ),
  error: z
    .string()
    .max(200)
    .nullable()
    .describe(
      "Why the busy runners' jobs couldn't be read just now, in plain words; null when they were, or when no runner was busy. The runners themselves are as last read.",
    ),
})
export type RunnerList = z.infer<typeof RunnerList>

export const runners = defineAction({
  name: 'github.runners',
  label: 'Show the runners',
  description:
    "Each self-hosted runner of the watched repositories by name, with its state: busy (running a job), idle (online, waiting for work) or offline (registered but not started); and for a busy one the job it runs now: the job's and its workflow's names, the branch or pull request it runs for, and when it started. Call it when the owner asks what the runners are doing, which runner runs what, or how runners work. Names and states come from the last look; only a busy runner's job is read from GitHub now. A runner missing from the list is parked, not broken: extra runners started for busy stretches are taken off the list when stopped.",
  outside: true,
  input: z.object({}),
  output: RunnerList,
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
    "Sent once when an open pull request's checks turn to failing, with its number and how many open pull requests are failing now. A draft's checks never send it or count.",
  payload: z.object({ number: z.int().min(1), failing: z.int().min(1), at: z.iso.datetime() }),
  retain: false,
})

export const pullMerged = defineEvent({
  topic: 'github.pullMerged',
  description: 'Sent once for each pull request seen merged, with its number and the day’s count.',
  payload: z.object({ number: z.int().min(1), today: z.int().min(1), at: z.iso.datetime() }),
  retain: false,
})

export const boardsUpdated = defineEvent({
  topic: 'github.boardsUpdated',
  description:
    'Sent after the boards were read or a move was made, with how many boards there are. The body reads the boards again on it.',
  payload: z.object({ boards: z.int().min(0), at: z.iso.datetime() }),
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
