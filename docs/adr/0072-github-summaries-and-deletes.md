# 0072. The GitHub portal summarizes issues with AI, and deletes issues and milestones

- Status: Accepted (2026-11-26, in the pull request that builds it)
- Date: 2026-11-26
- Deciders: Benny (owner: asked for the summaries, #1308, and the deletes, #1309, and answered #1309's two questions), plus Claude, who drafted it
- Amends: [0067](0067-the-github-portal-moves-the-owners-boards.md) decisions 2 and 8. The rest of 0067 stands.

## Context

ADR-0067 let the GitHub portal make four writes and nothing else ("never creates, closes or deletes anything"), and kept every body from Claude ("Never a body"). On 2026-11-26 the owner asked for two things that cross those lines:

- **#1308:** a short summary under each issue of a milestone, written by AI only when the owner presses Summarize in the board's issues panel. A summary is written from the issue's title and body, so the body has to be read and sent to the model.
- **#1309:** delete an issue or a whole milestone from the board, each behind an in-place "Are you sure?". The owner's two answers that day: Delete issue closes the issue as not planned; Delete milestone removes the milestone from GitHub for good and takes its open issues in one go.

The security review of the summaries found two gaps that shape how a body reaches the model: a body could forge another issue's label in the same call, and a card may hold sub-issues of another repository, whose numbers would name this repository's issues.

## Decision

1. **Two more writes, at the owner's press in the portal's body only.** Delete issue closes the issue as not planned, clears its milestone and takes it off its milestone's card: it can be reopened and put back on GitHub. It closes first and then takes off that one link, between the issue and the card the board names as its parent, both in the same repository; when GitHub refuses the link, the answer says so and a second press finishes it. Delete milestone closes its open issues as not planned, then deletes the milestone for good, then closes the card's own issue as not planned. The one helper still makes every write by kind; no caller hands it a path, a method or a query. The portal still creates nothing, edits no title, body, label, comment or assignee, deletes no issue for good, and edits no file of a repository.
2. **Who presses:** `ctx.startedBy === 'owner'` only. Never Silas (`tool: false`, and refused when called), never an automation (`automatable: false`), never another portal (no `uses` grant), never a job. Both carry `risk: 'delete'`, and the body asks "Are you sure?" in place before either.
3. **A milestone's steps run in that order and stop at the first refusal,** saying how far they got; a second press finishes what is left. Closed issues are never touched, and only the milestone's own open issues in its own repository are closed. The findings card and a lane are refused.
4. **Audit as ADR-0067 decision 5:** a `github_writes` row a step, with ids and counts, never a title.
5. **ADR-0067 decision 8, amended:** an issue's body is read from GitHub only on the owner's press of Summarize, 4,000 characters of it at most, and goes to the model through `ctx.ai` as marked outside text, with no tools, each issue under a random key made for that call, never its number. Only the card's issues of the card's own repository are sent. The summary is kept as plain text and shown only in the board's panel: never in `github.board`'s answer, Silas's prompt, Telegram or GitHub. Silas still sees titles only.
6. **ADR-0067 decision 6 stands:** no session, test or eval writes to a real board through the portal; tests use a fake fetch.

## Consequences

- A deleted milestone can't be brought back: GitHub deletes it for good. Its issues are closed as not planned, not deleted, so each can be reopened, without the milestone. The body's "Are you sure?" says what goes before the press.
- The write helper has four more kinds: an issue closed as not planned with its milestone cleared, an issue taken off its card, an issue closed as not planned alone (a deleted milestone's issues and its card), and a milestone deleted. `test/write-surface.test.ts` lists every kind, so a new one can't slip in.
- The board treats an issue or card closed as not planned as gone: a deleted card leaves the board and a deleted issue leaves its card's list at the next read. A card's counts are GitHub's own, and a deleted issue is off its card, so they no longer hold it. An issue closed as not planned on github.com itself still counts in its card's totals until it is taken off the card there.
- The portal edits no file of a repository: a Roadmap row that names a deleted milestone is the repository's own to tidy.
- A summary costs one capped AI call per 20 issues, under the home's caps (ADR-0008, ADR-0023), and only when the owner presses. A body now reaches Claude, bounded by the outside-text mark, no tools, the random keys and a plain-text answer cut to 400 characters; because a summary is model text made from outside text, it stays out of everything Silas reads.
- Revisit if the owner wants Silas to delete (a tool would need `may: ask` and Run behind the outside hold), or wants a body in Silas's reads.

## Alternatives considered

- **Delete an issue for good.** The owner chose closing as not planned, which can be undone; deleting for good needs admin rights and a GraphQL mutation beyond the portal's one constant document.
- **Delete a milestone and leave its open issues open without one.** The owner chose to take them in one go.
- **Summaries on `BoardIssue` and `github.board`.** That puts model text made from outside text into Silas's tool results.
- **Summaries written when the panel opens, or by a job.** The owner said only on the press; anything else spends the caps without being asked.
- **Number labels for the issues in a summary call.** A body could forge another issue's label; a random key a call can't be guessed from the text.
