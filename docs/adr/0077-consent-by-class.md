# 0077. Consent by class: one grid, three destinations, every cell on

- Status: Accepted (2026-11-27: the owner asked for O6 to be built and left the calls to the builder; the decisions are the ones planned in #106 and #112, with the changes named below)
- Date: 2026-11-27
- Deciders: the owner (asked for O6 to be built); drafted by Claude from #106, #112 and the code as built
- Supersedes in part: [0022](0022-silas-one-assistant-many-doors.md), the one cell of its class grid that starts `finance` off on Telegram. Sharpens [0036](0036-what-silas-may-sense.md), decision 2's default for `activity`. The rest of both stands.

## Context

ADR-0020 rule 8 gave every table a sensitivity class, written in its plugin's README until a catalog existed. ADR-0022 said which door may carry which class by default, and #112 planned the owner's grid. Both were written before most of today's portals:

- **Finance was new to every door.** ADR-0022 started it off on Telegram because it would arrive with O10. Since then Amazon and Deals shipped, their tables are recorded as `finance`, and their replies, alerts and baskets go to Telegram every day.
- **Physique had a consent of its own** for sending photos to the model, and #112 leaned on it for "media to the AI". #756 removed it: photos go to the model on the owner's press.
- **Activity was to stay out of the AI until the owner allowed it** (ADR-0036). The owner allowed home-or-away summaries on 2026-11-22 (#1083), and `presence.status` is one of Silas's tools.
- **No other screen, web chat or MCP door exists** (ADR-0064 for MCP; web chat and paired devices are O7's).

The owner's instruction for this work was that nothing in use may stop working unasked.

## Decision

1. **The data catalog is where a class lives** (#106). Each portal lists its tables in its portal master's `knows.data`, each with a class; core lists its own. `pnpm check` refuses a table or a tool that no entry names. A table's class is the one its README or schema already recorded, or the more sensitive of that and the entry. The classes are `general`, `activity`, `health`, `finance`, `media` and `secret`, in that order of sensitivity; a portal can never declare `secret`.
2. **One grid, one policy function.** The grid is classes against destinations, stored as one setting of the home. Everything that sends data somewhere asks the same function: class and destination in, yes or no out.
3. **The destinations are the ones that exist:** Silas's AI, Telegram and the export folders. A screen other than the hub PC, a web chat or any other way in gets its column when it is built, starting with the defaults ADR-0022 gives it. The hub PC's own screens are never limited.
4. **Every cell starts on,** because that is how data flows today. This replaces ADR-0022's "finance on Telegram: no, until the owner turns it on" with that same ADR's rule, "what a door carries today, it keeps": finance is no longer new to Telegram. For `activity`, ADR-0036's "never to the AI until the owner allows that class" is met by the owner's yes of 2026-11-22; the cell is how the owner takes it back.
5. **`secret` is not a cell.** It goes nowhere, and no request, stored value or portal can change that.
6. **Tightening applies at once; loosening asks.** Only an admin token changes the grid, and the route itself refuses to turn a cell on without an explicit confirm, so the hub's question is not the only guard.
7. **What is judged by which classes.** A tool's result: the entries that name the action. A memory fact and a daily line: their own class. Everything else sent on a portal's behalf (its own AI call, an alert, a nudge, a command's reply, a proposal, an export): all of the portal's classes, and it is blocked when any one of them is.
8. **What a block looks like.** The model is not offered the tool, and a call to it never runs. A portal's AI call is refused before anything is reserved or spent. On Telegram the owner gets one neutral line with no photo and no button ("Something needs you in the hub."; for a nudge, "A check-in is due."). An export writes nothing. A refusal logs the class, the destination and the action or portal name, never the content.
9. **Nothing talks first about consent.** No prompt to review the grid, no nudge, no alert.

## Consequences

- **Easier:** one place answers "may this go there". A new portal gets consent by listing its tables. A new door is a column.
- **Harder:** a portal that holds two classes is blocked as a whole on a door when either class is, except for its tools, which are judged one by one. A portal that wants finer control declares `classes` on its own AI calls.
- **Watch:** with every cell on, the grid protects nothing until the owner turns a cell off. A new home starts the same way.
- **Watch:** the nudges source's daily line, classed `health`, was kept from the model only because nothing could allow it. It now follows the grid, so it goes until health is turned off for the AI.
- **Revisit if:** the first bank data arrives (O10). ADR-0022's reasoning for keeping account balances off Telegram still holds for it, and it may need a class of its own apart from shopping.

## Alternatives considered

- **Classing Amazon and Deals `general`,** so ADR-0022's table could stand. It contradicts what both portals recorded for their own tables, and leaves the owner no way to keep purchases off a door.
- **Starting finance off on Telegram as ADR-0022's table says.** Amazon's and Deals' Telegram replies would turn into the neutral line the moment this merged, unasked.
- **Columns for the screens, web chat and MCP now.** Nothing would enforce them, and a switch that does nothing is worse than no switch.
- **The portal's most sensitive class alone decides.** A portal that holds health and photos would send a health line while health is blocked, as long as media is allowed.
