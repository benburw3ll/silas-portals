# 0058. Silas's tools stay bounded as portals keep coming

- Status: Accepted (2026-11-22, in the pull request that builds it); decision 5's cap and ceiling superseded by [0060](0060-portals-have-no-tool-cap.md)
- Date: 2026-11-22
- Deciders: Benny (owner: asked for a check-up of Silas's brain "before we continue to grow cause im going to just keep growing this"); drafted by Claude from #1147
- Builds on: [0011](0011-assistant-and-telegram-in-core.md) (the tool list is built once per message, so the cached prefix holds), [0049](0049-the-prompt-is-a-row-of-the-console.md) (plan turns from the desktop prompt)

## Context

Every portal adds tools to Silas. A message that names its portals gets only their tools (`touchedPortals()`, at most `MAX_PORTALS = 4`), but every doubt sends all of them: the reasons `many`, `follow-up`, `few`, `think`, `low-budget`, `router-failed` and `router-wide`, and a plan turn from the desktop prompt (up to `MAX_PLAN_TOOLS = 120`).

Measured on 2026-11-22 from the shipped plugins' contracts: 19 portals expose about 123 tools and 93,000 characters of names, descriptions and schemas, about 25,000 tokens. To-do has 35 tools, Amazon 18, People 15, Deals 12. Each new portal makes every such turn slower, dearer when the cache is cold, and worse at picking the right tool: the API's own guidance is that tool choice degrades past 30 to 50 tools in context.

Nothing measured this. The size was found by hand, and no test or command would have said when it doubled.

What was checked against the Claude API's documentation (the tool search page, read 2026-11-22) and the SDK in the catalog (`@anthropic-ai/sdk` 1.3.0):

- **Tool search is stable, with no beta header,** on every model core uses. The SDK's `ToolUnion` holds `ToolSearchToolBm25_20251119` and `ToolSearchToolRegex20251119`, and `Tool` has `defer_loading`, in the plain `client.messages` namespace core already calls.
- **Deferred tools are still sent** in `tools` on every request. `defer_loading: true` only keeps a tool's definition out of the model's context until a search finds it; the API then expands a `tool_reference` inline in the conversation.
- **Strict tools work with it.** The strict-mode grammar is built from the whole `tools` list, deferred ones included, so the limits `MAX_STRICT_TOOLS`, `MAX_STRICT_OPTIONAL` and `MAX_STRICT_UNIONS` count as before and deferring recompiles nothing.
- **The cached prefix holds.** Deferred tools are left out of the prefix and a found tool is appended in the conversation, so finding one mid-turn doesn't change what was cached. A deferred tool may not carry `cache_control` (a 400); core puts its breakpoints on the system text and the request, never on a tool, so nothing changes there.
- **At least one tool must stay loaded** (a 400 otherwise). Core's own tools always are.
- **The reply holds two new block kinds,** `server_tool_use` and `tool_search_tool_result`. They go back unchanged in the next round, and a `server_tool_use` gets no `tool_result` (the API refuses one).
- A search returns up to 5 tools unless the model asks for more. It isn't metered as a server tool; a found definition costs input tokens like any other.

## Decision

1. **A turn that would send every portal sends most of them deferred** (option A). Where `touchedPortals()` answers `all: true`, or `planPortals()` builds a plan turn's list:
   - **Loaded as today:** core's own tools, and the tools of at most `MAX_PORTALS` portals the turn points at, taken in this order: the portals the message names, the chat's recent portals, the plan's focus.
   - **Deferred:** every other portal's tools, with `defer_loading: true`, beside one search tool. The list keeps the plugins' order, so it is the same list for the same portals.
   - **The search tool is BM25** (`tool_search_tool_bm25_20251119`): the model searches in plain words, and the tools' descriptions are written in plain words. It is one constant in `prompt.ts`; the regex variant is the swap if a real-model run shows it finds tools better.
   - **The prompt says what can be found:** one line naming the deferred portals, so Silas knows a tool for them exists and searches instead of saying it can't.
   - **Strict mode goes to the loaded tools only.** The documentation says the grammar is built from the whole list, but on the real model (2026-11-22) a list with strict deferred tools was refused with "the compiled grammar is too large", and the same list with strict mode on its loaded tools only was accepted, with four portals loaded too. The plugin host checks every input with zod either way.
     - Since 2026-12-03 (#1387) no tool is sent strict (`MAX_STRICT_TOOLS = 0`): on a tool set the API had not seen, the first streamed event came after 4.70 s strict and 0.44 s plain on a weigh-in, and 6.55 s and 0.64 s on a to-do turn. The plugin host's check of every input is unchanged.
2. **A message that names its portals is unchanged:** the same tool list as before, no search tool, nothing deferred.
   - Amended by [0063](0063-every-portal-in-reach.md) (the other portals go deferred) and, since 2026-12-03, by [0085](0085-big-portals-load-everyday.md): a loaded portal past `PORTAL_LOADED_TOOLS` loads its everyday tools and defers the rest.
3. **A found tool runs through the same path as any other:** `runTool`, `may`, the holds, plans and the plugin host's own check of the input. Deferring changes what the model sees first, never what a call may do.
4. **The fallback is a hard budget** (option D), used only where tool search can't be sent (a model or a gateway that refuses it): a portal outside the loaded ones sends its read tools only, and Silas says a change there needs the portal named. It is a switch in code, not a setting.
5. **The gate keeps the catalogue bounded** (option C):
   - `toolLoad(groups)` in `apps/core/src/assistant/budget.ts` counts each portal's tools and characters from the exact definitions `claudeTools()` sends.
   - `ALL_TOOLS_CHARS = 122,000`: the every-portal list's size on 2026-11-22 (101,638 characters with core's own tools) plus 20%. `apps/core/test/assistant-tool-budget.test.ts` fails when the shipped plugins' every-portal list passes it, and, once the turns above defer, when what such a turn loads in full passes it. Raising the figure is a decision: it changes here, with the measurement that justifies it.
   - `pnpm check` warns when one portal has more than 20 tools and refuses more than 40, unless the portal is on this list: To-do (41 tools on 2026-11-23: two pull requests added tools to it while this gate was being built; #1176 widens its tools and takes it off the list). A portal past 40 is split, or its tools widened, before another is listed here.
   - `cli assistant tools` prints each portal's count and characters and the total, largest first.
6. **Logs and the hub's Silas page** carry how many tools a turn loaded and how many it deferred or left out: counts and portal ids, never a message.
7. **The cost reservation of a deferring call is an estimate, not a ceiling.** Core reserves for two searches of 8,000 tokens of found tools each, on top of the call itself (`TOOL_SEARCH_STEPS`, `worstCaseSearchUsage()` in `apps/core/src/ai/pricing.ts`). The API gives no way to cap how often the model searches or how many tools one search returns, and it stops its own loop only at ten steps; reserving for all ten, each returning every deferred tool, would refuse every such turn at the default caps. A call that searches more is logged with a warning and the ledger records what it really cost, so the caps hold from the next call on. Every other call is still reserved at its true worst case. Making this a hard stop (ending the call at the third search) or falling back to decision 4 is the owner's call, because it touches the caps.

## Consequences

- An unsure turn loads core's tools and at most four portals' instead of all nineteen's; the rest cost nothing until a search finds one. A twentieth portal adds a name to one prompt line, not its whole tool list to every doubtful turn.
- Finding a deferred tool costs one extra model step inside the same request (the search runs on Anthropic's side). A message that should have named its portal and didn't is slower by that step, where before it was dearer by every portal's schemas.
- The tool loop has two more block kinds to carry back untouched, and the fake AI client has to be able to answer with them, so tests can prove a deferred tool is found and run.
- The model can fail to find a tool it would have seen before. The line naming the deferred portals is the guard; the real-model eval's unnamed-portal scenarios (#1148, #1149) measure it. If those fail on BM25, try the regex variant before anything else.
- To-do passed 40 tools the day the gate landed, and the catalogue stood at 92% of `ALL_TOOLS_CHARS` (112,402 characters) once that day's other pull requests were merged in. Widening To-do's tools (one tool with an `op` instead of five) is #1176, and it is the next thing this decision needs.
- One unsure turn that searched ten times could pass a cap by about its own cost (about $2 at the dearest model's price) before the next call is refused. On the real model both checked turns searched once.
- Revisit when: the loaded part of an every-portal turn nears `ALL_TOOLS_CHARS` by itself; the API changes how deferred tools meet strict mode or the cache; or the eval shows Silas missing tools it used to find.

## Alternatives considered

- **B. A two-step turn** (a one-line index of portals, and a core tool that loads a portal's tools for the next round). It changes the `tools` list inside a turn, which throws away the cached prefix on every such turn (ADR-0011's whole point), and it is tool search built by hand with a worse cache story. Lost to A.
- **C alone** (fewer, wider tools and a ceiling). Needed, and it is the gate above, but by itself it only slows the growth: nineteen portals at 20 tools each is still 380.
- **D alone** (past a budget, read tools only). Simple and needs no API feature, but it makes Silas unable to change anything in a portal the owner didn't name, on exactly the vague messages ("yes, do that") where it most needs to. Kept as the fallback.
- **The regex search variant.** The model writes a Python pattern; it suits a catalogue with strict name prefixes searched by keyword. The portals' tools are described in sentences, and a vague request is closer to a sentence than to a pattern. Kept as the swap.
- **A custom search in core** (a client tool that returns `tool_reference` blocks). It would let core rank by its own portal aliases, at the price of one more thing to build and test. Not needed until the built-in search is shown to miss.
