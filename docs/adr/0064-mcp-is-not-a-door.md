# 0064. MCP is not a door

- Status: Accepted (2026-11-25, in the pull request that records it)
- Date: 2026-11-25
- Deciders: the owner (closed #102 with the rest of O3 as not needed, 2026-11-22); drafted by Claude (#1197)
- Supersedes in part: [0022](0022-silas-one-assistant-many-doors.md), its MCP door only. The rest of 0022 stands.

## Context

ADR-0022 named MCP a door "of another kind" (#102): the owner's Claude app would do the thinking with Silas's prompt and call the portals' tools directly, as the door for long chats on the owner's Claude subscription, proving the owner with a token of its own, and with a column of its own in the grid of which door carries which class of data. ADR-0023 leaned on it for long chats.

On 2026-11-22 the owner closed O3: the AI caps became owner settings, and the rest, #102 among it, was closed as not needed. No MCP server was ever built. The docs still described MCP as a door to come: the "Door" line in `AGENTS.md`'s Terms, the doors diagram and its lines in `docs/ARCHITECTURE.md`, and ADR-0022 itself (#1197).

What exists in code is one word: core's call kind `'mcp'` (`CallVia` in `apps/core/src/plugins/host.ts`), which is one of the chains that never reach AI (`NO_AI_CHAINS`, ADR-0026). Nothing makes a call of that kind.

## Decision

1. **MCP is not a door, and none is planned.** The doors are Telegram, web chat (#101) and the screens: the desktop console and the hub window. Telegram stays the everyday door, as ADR-0022 decided.
2. **What this takes out of ADR-0022:** MCP in its door words, "MCP is a door of another kind", "MCP is the long-chat door", MCP's own token among the ways a door proves it is the owner, and the MCP column of its class grid, with the lines about it. Everything else in 0022 holds: one Silas in core, chat doors as adapters behind one interface, the door comparison, and the class grid for the screens, web chat and Telegram.
3. **Not touched:** ADR-0022's "an outside MCP server that Silas calls, when a live lookup is enough". That is Silas reaching out to a service, not a way in, and it is not decided here.
4. **The code keeps `'mcp'`.** The call kind and its place in `NO_AI_CHAINS` stay as they are: they cost nothing, nothing calls them, and a way in of that kind, if one ever comes, starts with its chains already kept from AI. Removing them would change core's chain rules for no gain.
5. **Long chats run in the chat doors,** under the AI caps like every other turn (ADR-0023). ADR-0023's "long chats run on the owner's Claude subscription" has no door behind it any more.

## Consequences

- **Easier:** the docs say what exists. No issue, door interface or class grid has to make room for a door that isn't coming.
- **Harder:** a long or exploratory chat is an ordinary capped turn; nothing moves it off the API key.
- **Watch:** an issue, doc or prompt that names MCP as a way in to Silas is out of date; the call kind `'mcp'` in code is not a sign that one exists.
- **Revisit if:** the owner asks for Claude's own apps to reach the portals. That takes a new record: the door, its token, and its column in the class grid, starting with `general` alone as 0022 had it.

## Alternatives considered

- **Leave ADR-0022 as it is and fix only the docs:** the record that decided the doors would still promise one, and the next reader of 0022 would build toward it.
- **Remove the `'mcp'` call kind from core:** a change to core's call kinds and chain rules that nothing needs, in code that guards which chains reach AI.
- **Keep MCP as a door "later":** the owner closed it as not needed; a later ask is a new record, not a standing promise.
