# 0067. The GitHub portal moves milestones and issues on the owner's boards

- Status: Accepted (2026-11-26, in the pull request that builds it)
- Amended in part by: [0072](0072-github-summaries-and-deletes.md) (decision 2: the deletes' writes; decision 8: an issue's body goes to the model on the owner's Summarize press)
- Date: 2026-11-26
- Deciders: the owner (#1243); drafted by Claude
- Builds on: [0025](0025-portal-masters.md), [0026](0026-portals-talk-through-core.md), [0054](0054-the-browser-link-may-act-and-the-owner-presses-buy.md) point 10, [0059](0059-outside-content-is-data.md)

## Context

The owner wants every repo's board in the GitHub portal, and wants to move milestones and issues there (2026-11-26). Until now the portal only read: its token was a read-only one, and every call was a GET. A move makes it the first portal that writes to an outside account over that account's API. ADR-0054 covers acting in the owner's own browser, and ADR-0025 and ADR-0026 cover `may` and chains between portals; none covers a portal's own writes to an outside service.

What was measured against GitHub on 2026-11-26, read-only:

- A fine-grained token can't reach a Project owned by a user account. A classic token needs `project` for the Project and `repo` for private issues and milestones.
- GitHub answers a classic token's scopes in the `X-OAuth-Scopes` header, and sends no such header for a fine-grained one.
- REST returns a Project's items in the board's manual order and sets a card's field, but can't place a card: that needs GraphQL's `updateProjectV2ItemPosition`.
- The board has other writers already: the owner's board scripts, and the repo's milestone-cards workflow, which moves an issue under its new milestone's card within a minute.

## Decision

1. **One token.** One classic token with `project` and `repo`, stored as the secret `github.token`, serves the whole portal: pull requests, runners and boards. The portal reads the token's scopes from `X-OAuth-Scopes` on `GET /user`, shows them, and never asks for more. A token that lacks a scope keeps what it can do: pull requests read without `project`. The token goes to `https://api.github.com` only, in the `Authorization` header. It is never logged, printed, stored outside core's secrets or sent to Claude. The client builds every URL itself: it takes only the cursor from a `Link` header, and a write never follows a redirect.
2. **Four writes, and nothing else:**
   1. a milestone card's lane: REST `PATCH users/{u}/projectsV2/{n}/items/{id}`, setting the lane field to one of its options;
   2. a card's place: GraphQL `updateProjectV2ItemPosition`, the portal's one GraphQL document, a constant with variables, sent once per move;
   3. an issue's milestone: REST `PATCH repos/{o}/{r}/issues/{n}` with `milestone` alone;
   4. an issue's place under its card: REST `PATCH repos/{o}/{r}/issues/{card}/sub_issues/priority`.

   The portal never creates, closes or deletes anything, and never edits a title, a body, a label, a comment or an assignee. One helper in one file makes the four writes, by kind: no caller hands it a path, a method or a query. A test fails when another file of the portal's server names a write method.

3. **A write names only what the portal read.** A move names a repo, a card, an issue, a milestone and a lane by the numbers and names the board shows. Every id that reaches GitHub (the Project's, the item's, the field's, the option's, the issue's) comes from the portal's own tables, written by its reads, and is checked for its shape before it goes into a path. A repo, card, issue, milestone or lane the last read didn't hold is refused before any request. The Done lane is read-only: a milestone gets there by closing.
4. **Who presses:**
   - The owner's own key, button or drop in the body runs at once.
   - Silas's move is a tool that ships as `may: ask`, and waits behind Run after the board read it needs (ADR-0059). Its Run line comes from the action's `describe`.
   - Nothing else moves anything: not a job, a listener, an automation, a nudge, a Telegram command or another portal's `ctx.call`. The two move actions are `automatable: false`, and the portal refuses a call that isn't the owner's press or Silas's tool (decision 7).
   - A move is not a Proposal: it is the owner's ask, not Silas changing itself.
5. **Audit.** Every move, done, refused or failed, writes a row to `github_writes`: the time, the door (`body`, `silas`, or `other` for a call it refused), the kind of write, the repo, the number and the outcome. Class `general`, kept 30 days. GitHub's own history records each change under the token's account. Core's `call_audit` is not widened.
6. **The first real write is the owner's,** made in the body. No session, test or eval writes to a real board through the portal: tests and evals use a fake fetch.
7. **Core tells a portal who started the call.** `ctx.startedBy` is `owner` for an action call over the owner's HTTP door at the top of its chain, under the token's own scope (a press in the portal's own body, or the admin token; never another portal's widget through `uses`), `silas` for a tool call in a message to Silas, and `other` for everything else. It is read-only, and holds no id. This is the small part of ADR-0054's act grant that a portal writing over an API needs.
8. **What Claude sees:** milestone and issue titles, as it sees pull request titles, marked as outside text, class `general`. Never a body: a card's body is read for its milestone marker and dropped.

## Consequences

- The stored token is stronger than the one it replaces: classic `repo` reaches code as well as issues. The portal's own code is the only limit on what it does with it, which is why decision 2 puts every write in one file behind one test. A leak costs more than before; the token stays encrypted in core's store (ADR-0004, ADR-0016).
- A second kind of call: GraphQL has its own hourly budget, spent one point a move.
- Two writers can move the same card. A move is one or two single calls and the body re-reads the board after it, so the last write wins and the board shows it. The owner's board scripts already leave a card's lane and place alone once it has them.
- An issue moved to another milestone shows under its new card once the repo's workflow has moved it, within a minute; a repo without that workflow shows it after its next card sync.
- Revisit when GitHub lets a fine-grained token reach a user's Project (the token can then be narrowed), when REST can place an item (the GraphQL call goes), or if a second portal needs to write over an API (decision 7 then grows into a grant core checks).

## Alternatives considered

- **Two tokens, a read-only one and one that writes.** The owner chose one: two secrets to make, store and renew for one portal.
- **A read-only board that links out to GitHub.** The owner prioritises on this board; a link out is the detour the board is there to remove.
- **Drag only.** Keys and buttons ship as well: the console is driven from the keyboard.
- **A grant core checks, as for the browser link's acts.** Right once two portals write over an API. For one portal it is a registry change for a single caller; `ctx.startedBy` gives the portal what it needs to refuse and to record.
