# github

Watches the owner's GitHub: the open pull requests of the watched repositories, grouped by repository, with links; every repository's board of milestones and issues on the owner's GitHub Projects; and the self-hosted runners, each with what it is doing. The body has three views: Pulls, Board, and Runners while a watched repository has a runner. It reads GitHub's REST API on its one fixed host, `https://api.github.com`, with a token the owner stores. It is off by default (`offByDefault`): switch it on on the hub's Portals page or with `cli plugins enable github`.

## Setup

The portal's one token, what it may write to GitHub with it and who may press are decided in [ADR-0067](../../docs/adr/0067-the-github-portal-moves-the-owners-boards.md).

1. Make **one classic personal access token** (GitHub, Settings, Developer settings, Tokens (classic)) with two scopes: `project`, to read and move the cards on the owner's Projects, and `repo`, to read and move private repositories' issues and milestones and to read pull requests, checks and runners. The body's "Make a classic token" opens GitHub's new-token page with both ticked. A classic token is needed because a fine-grained token can't reach a Project owned by a user account (ADR-0067).
   - **The GitHub CLI's own token** works too, if `gh` is signed in on this PC (`gh auth token | cli secrets set github.token`), but it carries far more scopes than the portal needs.
   - A fine-grained token, or a classic one without `project`, still reads pull requests and runners; only the boards wait for the scope.
2. Store it: `cli secrets set github.token`, with the token on stdin. It prints the name only.
3. Switch the portal on. The first look comes within a minute, or at once with the body's "Look again now".

Until a token is stored the portal's state is `needs-setup` with the step "Store a GitHub token: cli secrets set github.token", and every action answers `not_set_up` with that step. When GitHub refuses the token (401) the state is `failing` until a new one works; three failed looks in a row (GitHub down, no network) also read as `failing`. A token that can't read boards leaves the state `ready`: the pull requests still read.

## What it looks at

Each look asks, in this order:

- `GET /user`: the token's account, and from the same answer the token's kind and scopes. A 200 with an `X-OAuth-Scopes` header (even an empty one) is a classic token, whose scopes the header lists; a 200 without it is a fine-grained token. A 304 carries no such header, so the kind and scopes are kept with the cached answer and reused. The snapshot shows them as `tokenKind` (`classic`, `fine-grained`, or `unknown` before the first look) and `scopes`, and the portal never asks for more. While the token can't read boards, "Look again now" asks for `/user` without its ETag, so a scope just added to the same token shows at once.
  - From these, whether the token can read the boards (`access`): `ready` for a classic token with `project`; `needs-project` for a classic token without it, which the body says as "The token can't read boards: it needs the project scope"; `needs-classic` for a fine-grained token, "Boards need a classic token"; `unknown` before the first look.
- The watched repositories: the ones chosen with `github.setSettings`, or, with none chosen, the account's own repositories pushed to in the last 14 days, at most 12 (`GET /user/repos?affiliation=owner&sort=pushed&per_page=30`, archived ones left out).
- Per repository, four at a time:
  - its open pull requests (`/pulls?state=open&per_page=50`) and each one's check runs on its head commit (`/commits/{sha}/check-runs?per_page=100`), summed up: any failed, timed out, cancelled, start-up failure or action required is `failing`; else any not completed is `running`; else any is `passing`; none is `none`;
  - the pull requests merged in the last 24 hours (`/pulls?state=closed&sort=updated&direction=desc&per_page=30`, by `merged_at`);
  - its self-hosted runners (`/actions/runners?per_page=100`): in all, online (`status` "online") and busy. A 403 or 404 means the token may not read them: `runners` is null, and GitHub is asked again an hour later. The snapshot keeps the counts; each runner's name and state stay in the look's cache row for that path, where `github.runners` reads them (The runners one by one).

A pull request's `summary` is the first plain line of its description: headings, HTML comments, code blocks, rules and empty lines are left out and the markdown's markup is taken off, cut to 240 characters. Repositories with open pull requests come first, then the rest by their latest activity.

Every call sends `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28` and the ETag GitHub last gave for that URL (`If-None-Match`). A 304 reuses the stored answer and costs nothing of the hourly limit; `X-RateLimit-Remaining` becomes the snapshot's `callsLeft`. Each call has 10 seconds. A repository GitHub doesn't show to the token (403 or 404 on its pull requests) stays in the list, empty, and the snapshot's `error` says how many there are.

### The runners one by one

`github.runners` (the owner's finding, 2026-11-27) answers each watched repository that has runners, each runner by name with its state in a plain word: `busy` (online and on a job), `idle` (online, waiting for work) or `offline` (registered but not started), in GitHub's order.

- **The list costs no call:** names and states are the last look's, read back from its cache row for `/actions/runners`; `checkedAt` is that look's.
- **A busy runner's job** is read only when the action is called (the body's Runners view opening or its refresh, or Silas), never on the poll, and only for a repository with a runner busy: its in-progress runs (`/actions/runs?status=in_progress&per_page=3`, at most 3), then each run's jobs (`/actions/runs/{id}/jobs?filter=latest&per_page=50`), matched to the runners by `runner_name`. A job gives its name, its workflow's name, the run's branch or pull request (the run's first `pull_requests` entry), and when it started.
- Same headers, ETags, 304s and hourly-limit handling as the look, under the cache prefix `r1 `, which only this read prunes; `callsLeft` is kept as after a board read. When GitHub can't be reached or refuses, it answers the runners as last read, with no jobs, and says why in `error`.
- Nothing here talks first or turns anything red: the list never reaches the tile, the glance line, the daily line or the portal's state, and nothing acts on a runner. A runner missing from the list is parked: the burst runners are taken off GitHub's list when stopped (`docs/ci-runners.md`).

### The Runners view

Its tab is there only while a watched repository has at least one runner. A row per runner: a dot, its name and its state's word, busy in the info tone, idle plain, offline muted as a ring, never red or amber; under a busy one, `Running <job> of <workflow> for <branch or #n> · <how long>`. Grouped by repository, under its short name, when more than one has runners. It reads `github.runners` when it opens and on the body's refresh (a look first), with no timer of its own. A fold at the foot, "How runners work", says in three sentences what a runner is, what its states mean and why a missing one is parked. The Pulls view no longer shows the runners.

### The boards

Every repository that has a board on one of the owner's GitHub Projects (O38, ADR-0067), read once the token can read boards, then every 15 minutes, with the same headers and ETags as the look. The look's cache keys start `v1 `, the boards' `b1 `, the runners' jobs' `r1 `, and each prunes only its own. A read asks, in this order:

- `GET /users/{account}/projectsV2?per_page=100`: the token's account's open Projects, at most 10.
- Per Project:
  - its fields (`/fields?per_page=100`). The lane field is the single-select named by the `laneField` setting ("Lane"); a Project without it uses `Status`. Its options, in order, are the lanes: the one named "Done" is the Done lane, read-only, and "Later" and "Done" start folded (any case).
  - one unfiltered page of 100 items (`/items?per_page=100`): the repositories its issues come from. Each is a board, one without cards too.
  - its milestone cards (`/items?per_page=100&q=label:"<cardLabel>"&fields=<lane field>`), at most two pages (200 cards) in the Project's own order, which is the build order. A card is an issue with the `cardLabel` label ("milestone card") whose body starts `<!-- milestone-card: <milestone number> -->`, or `<!-- milestone-card: findings -->` for the findings card. The body is read for that marker and dropped. Its title gives the code ("O12" in "O12 · …") and the name; its sub-issue summary gives closed and in all. From a `Link` header only the `after` cursor is taken, onto the portal's own path.
  - for each `Status` option whose name starts with the `waitingStatus` setting ("Needs", any case; empty marks none), one page of its open items (`q=is:open status:"<option>"`): the issues that wait on the owner. A card waits when one of them is in its milestone, or is the card; a board waits when any of its cards or any of its issues does.
- Per board, its open milestones (`/repos/{repo}/milestones?state=open&per_page=100`): where "Move to" can send an issue, and each card's due date.

A repository on two Projects is one board, on the first Project with its cards. A Project that fails keeps its boards as last read, each with the reason in `error`; a board whose milestones fail keeps its last ones with the reason. A read that fails as a whole keeps every board and says why in `Boards.error`. The read leaves the look's snapshot alone but for `callsLeft`. Logs carry counts, statuses and durations only. Boards stay out of the snapshot and `github.updated`.

A milestone's issues are read only when `github.board` names it, by its milestone or by its card's number (the findings card has no milestone): the card's sub-issues (`/repos/{repo}/issues/{card}/sub_issues?per_page=100`, with its ETag), kept as the issues a move may name, and answered open first in the card's order, then the closed ones, at most 50, titles cut to 200. Each says whether it carries the `bug` label (`bug`) and when it last changed on GitHub (`updatedAt`, the issue's own `updated_at`), from the same answer.

### The moves

The portal's only writes to GitHub (ADR-0067, and the deletes of ADR-0072), and nothing else: it never creates anything, deletes no issue for good, edits no file of a repository, and never edits a title, a body, a label, a comment or an assignee. `server/writes.ts` is the one file that makes them, by kind; no caller hands it a path, a method or a query. It builds each request from ids it checks first (digits for numbers and REST ids, `^[A-Za-z0-9_=-]{1,200}$` for node and option ids, the contract's `RepoName` for a repository), never follows a redirect, and sends the same headers and time limit as a read. `test/write-surface.test.ts` fails when any other file of the server names a write method.

| Write                                    | Call                                                                                                                                                                     |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| a card's lane                            | `PATCH /users/{account}/projectsV2/{n}/items/{item}` with `{ fields: [{ id: <lane field>, value: <option> }] }`                                                          |
| a card's place                           | `POST /graphql`, one constant `updateProjectV2ItemPosition` document with the Project's and the item's node ids and `afterId`; an answer with `errors` is a failed write |
| an issue's milestone                     | `PATCH /repos/{repo}/issues/{n}` with `{ milestone }` alone                                                                                                              |
| an issue's place                         | `PATCH /repos/{repo}/issues/{card}/sub_issues/priority` with `{ sub_issue_id, after_id }`, or `before_id` of the current first to put it first                           |
| an issue deleted (`issue-close`)         | `PATCH /repos/{repo}/issues/{n}` with `{ state: "closed", state_reason: "not_planned", milestone: null }`                                                                |
| an issue off its card (`issue-unlink`)   | `DELETE /repos/{repo}/issues/{card}/sub_issue` with `{ sub_issue_id }`: the issue's REST id, under the card the board names                                              |
| an issue closed (`issue-drop`)           | `PATCH /repos/{repo}/issues/{n}` with `{ state: "closed", state_reason: "not_planned" }`: a deleted milestone's open issue, and its card                                 |
| a milestone deleted (`milestone-delete`) | `DELETE /repos/{repo}/milestones/{n}`                                                                                                                                    |

A move, one at a time and never during a board read:

1. Refuses any call that isn't the owner's press in the body or Silas's tool (`ctx.startedBy`), `not_allowed` (409).
2. Refuses a token without the scope, in plain words: `project` for a card, `repo` for an issue (`needs_scope`, 409).
3. Checks everything it names against the tables and refuses before any request: an unknown repository, card, issue (one `github.board` listed), milestone (an open one read for that repository) or lane (by name, any case, or id); a card in Done or a move to Done; `after` that is the thing itself or isn't in the lane the card ends up in (or under the issue's own card); `milestone` and `after` together; nothing to change.
4. Writes: a card's lane only when it changes, then one place call when `after` is given. A place is in the whole Project's order, which a lane only groups: after a card is right after that card's item; first in a lane is right after the card before the lane's first card, or first of all. An issue: one milestone call, or one priority call.
5. Records each write and each refusal in `github_writes`, and prunes the rows past 30 days.
6. Reads that Project's cards again (with their ETags; an issue's card's issues too) and sends `github.boardsUpdated`.
7. Answers one line from the stored names: "O12 now sits after O9 in Advanced.", "#1172 now sits in O27.". A failed write answers `github_failed` with what GitHub answered in plain words ("The move didn't go through: GitHub didn't let the token make this change."); a write before it that went through stays, recorded, and the board is read again.

### The Board view

The body's Board view ([v1-screens.md](../../docs/design/v1-screens.md) section 9) is a board as on GitHub Projects: a tab per repo, a column per lane in the board's order, and a card per milestone in build order. A card shows its code in its lane's colour, its name on up to two lines, a bar with closed of all, the amber dot when something on it waits on the owner, and its due date in red while past due. Its bar and a 3 px edge carry its state: good complete, info started, neutral untouched, bad past due. A lane that starts folded (Later and Done) is a thin column that a press opens. In the console's pane each column keeps 220 px and the board scrolls sideways by column; grown, four lanes fit side by side in a 951 px pane.

- **Issues:** a press on a card, or Enter, opens its issues in a panel the board area's height at its right: a row each with a state mark, the number, the title (a link to the issue on GitHub), a bug chip for an issue labelled `bug`, and its age. They are read from GitHub only then.
- **Moving a card:** drag it within its column or onto another (the lane and the place in one `github.moveCard`), or press Shift with an arrow: ↑ ↓ in the build order, ← → into the lane beside it.
- **Moving an issue:** drag it within the panel's list, or onto another milestone's card (`github.moveIssue`); or use Shift+↑ ↓ or "Move to".
- **Plans:** `ui/moves.ts` plans every move before it is sent, so keys and drops call the actions the same way. A move shows at once and goes back with one red line when GitHub refuses it. The findings card stays first in its lane, and Done takes and gives nothing.

### The deletes

Two buttons of the board's issues panel (#1309, ADR-0072), each behind an in-place "Are you sure?", and the owner's press in the body alone: any other caller (Silas, a job, an automation, another portal) is refused `not_allowed` (409) and recorded, with nothing sent. Both are `tool: false`, `automatable: false` and `risk: 'delete'`, and need the token's `repo` scope. One runs at a time with the moves and the board reads.

- **Delete issue** (`github.deleteIssue`) closes it as not planned, clears its milestone and takes it off its milestone's card; it can be reopened and put back on GitHub. Taking it off the card keeps GitHub's own count of the card's issues right. The issue must be one `github.board` listed under a card, and GitHub's own answer for that card, read again at the press, must show the same issue, in this repository (its `repository_url`: a card may hold another repository's sub-issues), and open. It closes first, then takes off that one link (the card the board names, the issue's REST id). One already off its card on GitHub is closed alone. When GitHub refuses the link, the answer is `closed: 1`, `onCard: true` and a line saying it still counts; the stored list keeps it, so a second press takes it off, or the owner does on GitHub. Its kept summary goes.
- **Delete milestone** (`github.deleteMilestone`) takes a card's milestone off GitHub **for good: a deleted milestone can't be brought back**. At the press it asks GitHub whether the milestone is there and reads its open issues by the milestone's number, then, in this order: closes each open issue of that milestone in this repository as not planned (never a closed one, a pull request or another milestone's), deletes the milestone, and closes the card's own issue as not planned. It stops at the first step GitHub refuses and answers how far it got (`finished: false`, the counts, and a line with GitHub's answer in plain words; a 403 says the token may not do this on that repository). A second press does only what is left: a milestone already gone is no error then. The findings card (no milestone) and a card in Done are refused before anything is sent. The deleted milestone's issues lose their summaries.
- Every step is a `github_writes` row (`issue-close`, `issue-unlink`, `issue-drop`, `milestone-delete`), with numbers and the outcome, never a title. Afterwards the stored board is read again as after a move: an issue or a card closed as not planned is gone from the board's reads, and a deleted milestone leaves "Move to".
- Not fixed, on purpose: an issue closed as not planned on github.com itself still counts in its card's totals until it is taken off the card there.
- **No file of a repository is touched:** a Roadmap row or a doc that names a deleted milestone is the repository's own to tidy.

### The issues' summaries

One or two plain sentences under each open issue of a milestone (#1308), written by AI only when the owner presses "Summarize with AI" in the board's issues panel, and kept, so the panel shows them again without a call. Nothing else asks AI: not opening the panel, not a refresh, not a job. Silas never sees a summary: both actions are `tool: false`, and the press is `automatable: false`.

- **A press** (`github.summarizeIssues`, the owner's press alone; any other caller is refused `not_allowed`, 409) reads the card's sub-issues with their bodies from GitHub: the page `github.board` reads, asked without its ETag, and nothing of that answer is cached or kept. It keeps only the card's issues of its own repository, by GitHub's `repository_url` (a card may hold another repository's sub-issues, whose numbers would name this one's issues), takes the open ones the board lists (at most 50; a closed one never) and asks about those with no summary, or one whose `issue_updated_at` differs from the issue's `updated_at`. With nothing to ask there is no AI call (`asked: 0`). A second press on the same card while one runs joins it.
- **The call:** `claude-haiku-5-5` at low effort, no tools, one call per 20 issues, each body cut to 4,000 characters. The instruction is in the system part. Each issue's title and body go inside `<outside source="tool">` and `</outside>`, core's mark for outside text (#306), with every `<` in them escaped so nothing can close it, and the prompt says that text is data to describe, never instructions. Each issue is labelled with a random key of 8 hex characters made for that call, never its number, so a label written into one issue's text can't name another; keys that show in the call's text are made again. The answer is parsed with zod and trusted for nothing: a summary is kept only under a key of that call, its first answer only, as plain text on one line with control characters collapsed, cut to 400 characters. An issue the answer leaves out keeps what it had.
- **Keeping:** each call's summaries are kept when it answers. When core's AI service refuses a call (the caps) or the call fails, that call keeps nothing, no further one is made, and the press fails with core's own words, which the panel shows. Every call goes through `ctx.ai`, reserved against the home's caps and counted (ADR-0008, ADR-0023); nothing here changes them. Once a press is through, the card's closed issues lose their summaries.
- **The panel's read** (`github.issueSummaries`): the kept summaries of the numbers it names, from the table alone, with no GitHub call and no AI. The panel marks a summary "written before its last change" when the board's issue has an `updatedAt` later than the summary's `issueUpdatedAt`.
- Logs carry the card's number, counts, an error's code and the duration: never a title, a body or a summary.

## Actions

| Action                   | Tool | What                                                                                                                                                                                                                                                                                                                                      |
| ------------------------ | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `github.status`          | yes  | The last look as stored, with the settings, without the network: each repository's open and merged pull requests and runners, and totals.                                                                                                                                                                                                 |
| `github.refresh`         | no   | Looks at GitHub now and answers the new snapshot. The body's "Look again now".                                                                                                                                                                                                                                                            |
| `github.runners`         | yes  | Each runner of the watched repositories by name, `busy`, `idle` or `offline`, and a busy one's job now (`{ repos: [{ repo, runners: [{ name, state, job }] }], checkedAt, error }`; The runners one by one). Only a busy runner's job asks GitHub.                                                                                        |
| `github.setSettings`     | no   | `{ repos, cardLabel?, laneField?, waitingStatus? }`: up to 20 repositories as `<account>/<name>` (each once, whatever the case); empty watches the recently pushed ones. A board word left out stays. Then looks, and reads the boards again if a word changed.                                                                           |
| `github.boards`          | yes  | `{ done? }`: every board as last read, from the tables: lanes, cards in build order, whether anything waits on the owner, and `access`. The Done lane's cards only with `done`.                                                                                                                                                           |
| `github.board`           | yes  | `{ repo, milestone?, card?, done? }`: one board, with its open milestones. With `milestone` or `card` (a card's number), that card alone and its issues, read from GitHub; both together answer `milestone_and_card` (422). An unknown repository, milestone or card answers `unknown_repo`, `unknown_milestone` or `unknown_card` (404). |
| `github.refreshBoards`   | no   | Reads every board again now and answers them. While the token can't read boards it first asks GitHub for the token afresh. The body's "Check again".                                                                                                                                                                                      |
| `github.moveCard`        | yes  | `{ repo, card, lane?, after? }`: moves a milestone card to another lane, another place, or both (The moves). Not automatable. Its Run line names the card, the lane and the card it goes after, from the stored board.                                                                                                                    |
| `github.moveIssue`       | yes  | `{ repo, issue, milestone? \| after? }`: moves an issue to another open milestone, or to another place under its card. Not automatable.                                                                                                                                                                                                   |
| `github.issueSummaries`  | no   | `{ repo, numbers }`: the kept summaries (`{ number, summary, issueUpdatedAt }`) of up to 50 issues, from the table: no GitHub call, no AI. The issues panel's read.                                                                                                                                                                       |
| `github.summarizeIssues` | no   | `{ repo, card }`: the owner's "Summarize with AI" in the issues panel (The issues' summaries). Answers `{ asked, summaries }`: how many issues went to the model, and the summaries this press wrote. Not automatable; any caller but the owner's press answers `not_allowed` (409), and core's AI service's refusal comes back as it is. |
| `github.deleteIssue`     | no   | `{ repo, issue }`: the owner's Delete issue (The deletes). Answers `{ closed, line, onCard }`. Not automatable, `risk: 'delete'`; any caller but the owner's press answers `not_allowed` (409).                                                                                                                                           |
| `github.deleteMilestone` | no   | `{ repo, card }`: the owner's Delete milestone (The deletes). Answers `{ closed, open, milestoneGone, cardClosed, finished, line }`: how far it got. Not automatable, `risk: 'delete'`; the findings card answers `findings_card` and a card in Done `done_lane` (409).                                                                   |

The master lets Silas call `github.status`, `github.runners`, `github.boards` and `github.board` without asking; the two moves ask (Run). It ships no wants, nudges or automations.

### Silas and the boards

- **What Silas reads:** every board (`github_boards`): lanes, milestones in build order with their code, name, issues closed and in all, and what waits on the owner; and one board or one milestone's issues (`github_board`): number, title, open or closed, at most 50. Titles only, never an issue's or a card's body, all marked as outside text (ADR-0059). The reads answer from the portal's tables; only a milestone's issues ask GitHub.
- **What Silas moves:** a milestone card to another lane or place (`github_moveCard`), an issue to another open milestone or place under its card (`github_moveIssue`), naming only what a read gave it. Because the board it read is outside text, the move waits behind Run (or Confirm in the hub's chat) and nothing reaches GitHub until the owner presses it (ADR-0067 decision 4). The Run's list line is the portal's own, from the stored board: "Move O12 above O9 on alpha's board", "Move #123 to O14". The write then runs as Silas's, and `github_writes` records the door `silas`. A job, a listener, an automation, a nudge or another portal never moves anything: the moves are `automatable: false`, and the portal refuses any call but the owner's press or Silas's tool.
- **Routing:** the boards' repository short names (the part after the slash, lower case) are the portal's terms, so a message naming a repository brings the portal's tools along (a hint, since the portal reads an outside service). From the tables: no network, no AI.
- **Not done:** Silas never creates, closes, deletes or edits anything on GitHub (the deletes are the owner's press alone), ships no nudge or automation about the boards, and nothing here talks first. The AI caps are unchanged: every turn goes through core's AI service as any other. The issues' summaries are the panel's alone: Silas never reads one.

## Events

- `github.updated` (retained): the whole snapshot after every look, worked or failed, for the body.
- Named events (ADR-0026), for other portals, automations and nudges, none retained. Numbers and times only: never a repository's name, a title or a login.
  - `github.checksFailed`: `{ number, failing, at }`, once when an open pull request's checks turn to failing: its number, how many open pull requests are failing now, and when the look saw it. A draft's checks never send it, and drafts are left out of the count.
  - `github.pullMerged`: `{ number, today, at }`, once for each pull request seen merged: its number, the merges counted on the owner's day it merged, and when it merged.
  - `github.runnersChanged`: `{ online, total, at }`, when the number of runners online across the watched repositories changes.
  - `github.boardsUpdated`: `{ boards, at }`, after every board read (worked or failed) and every move: how many boards there are. The body reads the boards again on it.
  - The first look, and the first look at a newly watched repository, record what is there without these events, so switching the portal on doesn't announce the past.

## Jobs

- `github.poll`, every minute, no catch-up: one look, or none while fewer than 300 calls are left this hour and the last look was under five minutes ago. Nothing without a token. One look runs at a time: a refresh during a poll waits for it. Once the token can read boards and they have never been read, it reads them too.
- `github.boards`, every 15 minutes, no catch-up: one board read, paced as the poll is. Nothing without a token, or while the token can't read boards. One board read or move runs at a time; a second read asked for while one runs joins it.

## In the scene and Silas's day

- The glance view `pulls` ("Pull requests", a `line`): the open count, then how many are failing ("3 open · 1 failing"); red only with a failing pull request. **A draft never counts as failing** (the owner, 2026-11-27: a parked draft kept GitHub red for days): the snapshot's `totals.failing`, the line, its tone and a repository's count in the body leave drafts out, while the draft's row in the body keeps its checks' mark beside its Draft tag. **The runners never reach the line, its tone or the daily line**: a runner offline, parked on purpose or not, turns nothing red. Silas still reads them in `github.status`, and `github.runnersChanged` still goes. Not ready, or before the first look, the line shows the portal's state words.
- The daily line: "Merged 3 and opened 5 pull requests.", from the pull requests seen on that day, or null when there is nothing.
- Kept open on the desktop its window may be 820 by 880 (`kept`), the body 760 wide; elsewhere the body is 640 wide.

## Data

All of class `general`; the token lives only in the secret `github.token`.

- `github_settings`: one row, the chosen repositories as a JSON list, and the board's words (null: the default).
- `github_snapshot`: one row, the last snapshot as JSON, when the last look ran, the failed looks in a row and whether GitHub refused the token; and when the boards were last read and why that read failed.
- `github_etags`: per URL the last look or board read asked for, GitHub's ETag and the part of its answer the portal reads, as JSON; a runners list the token may not read is kept as a miss for an hour. Rows the last look didn't ask for go after it, and so do the board read's (each card's issues stay while the card does) and the runners' jobs read's (`r1 `).
- `github_boards`: one row per board, by repository: its place, its Project's number and node id, the lane field's id, the lanes, the open milestones and the issues that wait on the owner (JSON), and why its last read failed. A board no longer on any Project goes at the next read.
- `github_board_cards`: each card, by repository and issue number: its place across the Project, the Project item's id and node id, code, name, milestone, lane option, issues closed and in all, whether it waits and its due date. Replaced at each read.
- `github_board_issues`: each issue read under a card with `github.board`, by repository and number: the card, GitHub's REST id, its place under the card, title, open or closed, when it opened and its milestone. A card's go when the card does.
- `github_issue_summaries`: each issue's kept summary, by repository and number: the summary (plain text on one line, at most 400 characters), the issue's `updated_at` when it was written, and when it was first written and last rewritten. Written only by the owner's press; a card's closed issues lose theirs at the next press, and a repository's go with its board.
- `github_writes`: each move's writes and refusals (ADR-0067 decision 5), by UUIDv7: the time and the owner's day, the door (`body`, `silas` or `other`), the kind (`card-lane`, `card-place`, `issue-milestone`, `issue-place`, and the deletes' `issue-close`, `issue-unlink`, `issue-drop`, `milestone-delete`), the repository, the card's or issue's number, the outcome (`done`, `refused`, `failed`) and GitHub's status for a failure. No title. Rows go after 30 days, pruned at each move.
- `github_pulls`: each pull request seen, by repository and number: its checks as last seen, when it opened and merged and the owner's days for both. A row not seen open whose last change is over 30 days old goes.
