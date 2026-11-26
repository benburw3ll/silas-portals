# github

Watches the owner's GitHub: the self-hosted runners online and the open pull requests of the watched repositories, grouped by repository, with links. It reads GitHub's REST API on its one fixed host, `https://api.github.com`, with a token the owner stores. It is off by default (`offByDefault`): switch it on on the hub's Portals page or with `cli plugins enable github`.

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
  - its self-hosted runners (`/actions/runners?per_page=100`): in all, online (`status` "online") and busy. A 403 or 404 means the token may not read them: `runners` is null, and GitHub is asked again an hour later.

A pull request's `summary` is the first plain line of its description: headings, HTML comments, code blocks, rules and empty lines are left out and the markdown's markup is taken off, cut to 240 characters. Repositories with open pull requests come first, then the rest by their latest activity.

Every call sends `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28` and the ETag GitHub last gave for that URL (`If-None-Match`). A 304 reuses the stored answer and costs nothing of the hourly limit; `X-RateLimit-Remaining` becomes the snapshot's `callsLeft`. Each call has 10 seconds. A repository GitHub doesn't show to the token (403 or 404 on its pull requests) stays in the list, empty, and the snapshot's `error` says how many there are.

## Actions

| Action               | Tool | What                                                                                                                                         |
| -------------------- | ---- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `github.status`      | yes  | The last look as stored, with the settings, without the network: each repository's open and merged pull requests and runners, and totals.    |
| `github.refresh`     | no   | Looks at GitHub now and answers the new snapshot. The body's "Look again now".                                                               |
| `github.setSettings` | no   | `{ repos }`: up to 20 repositories as `<account>/<name>` (each once, whatever the case); empty watches the recently pushed ones. Then looks. |

The master lets Silas call `github.status` without asking. It ships no wants, nudges or automations.

## Events

- `github.updated` (retained): the whole snapshot after every look, worked or failed, for the body.
- Named events (ADR-0026), for other portals, automations and nudges, none retained. Numbers and times only: never a repository's name, a title or a login.
  - `github.checksFailed`: `{ number, failing, at }`, once when an open pull request's checks turn to failing: its number, how many open pull requests are failing now, and when the look saw it.
  - `github.pullMerged`: `{ number, today, at }`, once for each pull request seen merged: its number, the merges counted on the owner's day it merged, and when it merged.
  - `github.runnersChanged`: `{ online, total, at }`, when the number of runners online across the watched repositories changes.
  - The first look, and the first look at a newly watched repository, record what is there without these events, so switching the portal on doesn't announce the past.

## Jobs

- `github.poll`, every minute, no catch-up: one look, or none while fewer than 300 calls are left this hour and the last look was under five minutes ago. Nothing without a token. One look runs at a time: a refresh during a poll waits for it.

## In the scene and Silas's day

- The glance view `pulls` ("Pull requests", a `line`): the open count, then how many are failing and the runners online ("1 failing, 6 of 6 runners online"); red with a failing pull request, amber with a runner offline. Not ready, or before the first look, it shows the portal's state words.
- The daily line: "Merged 3 and opened 5 pull requests; runners 6 of 6 online.", from the pull requests seen on that day (the runners only for today), or null when there is nothing.
- Kept open on the desktop its window may be 820 by 880 (`kept`), the body 760 wide; elsewhere the body is 640 wide.

## Data

All of class `general`; the token lives only in the secret `github.token`.

- `github_settings`: one row, the chosen repositories as a JSON list.
- `github_snapshot`: one row, the last snapshot as JSON, when the last look ran, the failed looks in a row and whether GitHub refused the token.
- `github_etags`: per URL the last look asked for, GitHub's ETag and the part of its answer the portal reads, as JSON; a runners list the token may not read is kept as a miss for an hour. Rows the last look didn't ask for go after it.
- `github_pulls`: each pull request seen, by repository and number: its checks as last seen, when it opened and merged and the owner's days for both. A row not seen open whose last change is over 30 days old goes.
