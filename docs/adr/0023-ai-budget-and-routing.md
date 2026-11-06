# 0023. AI budget and routing

- Status: Accepted
- Date: 2026-11-05
- Deciders: Benny, drafted by Claude
- Supersedes: the cap amounts in [ADR-0008](0008-ai-ledger-bridge.md)
- Amends: the assistant's default model in [ADR-0011](0011-assistant-and-telegram-in-core.md)

## Context

Silas is about to talk first, with a morning brief and nudges (O5), and to run a weekly review and learn from the portals' data (O6). Two things stand in the way.

**The caps would have stopped it.** Until #136 (merged on 2026-11-05, just ahead of this record), the caps were constants in code: $1 a day, $5 a month, $5 for all time and $0.50 a day per caller. The owner never chose the lifetime cap; it came with the first version of the ledger. It would have been spent within weeks, and Silas would have stopped for good. On 2026-11-05 the owner approved up to $15 a month, and asked for AI spending to be kept low as well as capped.

**The spending is higher than it needs to be.** What the code does today:

- **Silas's turns run on Sonnet 5.5 by default,** at 20 times Haiku 5.5's price per token (`apps/core/src/ai/pricing.ts`).
- **A plugin call that names no model runs on Opus 5.5** (`DEFAULT_MODEL` in `apps/core/src/ai/service.ts`), at 40 times Haiku's price.
- **About 25 tools go out with every message.** Tools come before the system prompt in a request, so any change to the tool set also breaks the prompt cache.
- **Three assistant tools call AI inside themselves** (`meal.ask`, `meal.edit_plan`, `hue.mood`), so one turn pays for two calls.
- **Nothing can wait for a cheaper rate.** Core has no Batch API path.

## Decision

**Caps are per-home settings** (#136).

- **Defaults:** $1 a day, $15 a month, no lifetime cap, $0.50 a day per caller, and a warning at 80% of the daily or the monthly cap. Total spend is still counted and shown.
- **Only the owner changes a home's caps,** in the hub or with the `cli`. No assistant tool, plugin, automation, proposal or MCP token can.
- **Lowering a cap is always fine.** Raising a default in code needs the owner's explicit OK, and nothing ever raises a cap by itself, near the end of a month or otherwise.
- **ADR-0008's reservation rule stands:** every call reserves its worst-case cost against every cap before it is made.

**One brain** (#138). An action run as an assistant tool, over MCP or by an automation returns data or takes structured edits; it never calls AI itself. Buttons and commands the owner presses may still call AI. Core refuses an AI call made inside the others.

**Model routing** (#139).

- Silas's chat turns run on Haiku 5.5 and move up to Sonnet 5.5 on deterministic signals.
- The model is chosen once per message, never inside the tool loop, because thinking blocks and prompt caches belong to one model.
- A plugin call that names no model gets Haiku 5.5.

**Lean context** (#140). Each message carries only the tools, and later the portal masters, of the portals it touches. They are chosen deterministically first (names, aliases, the portal last talked about), then by one cheap Haiku call, and only as a last resort by sending everything. For a given set of portals, the tools and the system prompt stay the same byte for byte, so the cache holds.

**Free first** (#141). Exact-message claims, commands, buttons and automations answer before Silas does. Near a cap, a low-budget mode keeps Silas on Haiku with lean limits, and tells the owner once.

**The Batch API for work that can wait.** Calls that can wait hours, such as the weekly review (#110), go through the Batch API at half price, behind an option in core's AI service that is built with its first user. A batch reserves its worst case when it is sent and settles when the result arrives. Nothing the owner is waiting for goes through a batch.

**Long chats run on the owner's Claude subscription** (#102). Claude's own apps reach the portals over MCP, so a long or exploratory chat costs nothing on the API key (ADR-0022).

**Spending is visible by feature** (#137), with a forecast for the end of the month.

## Consequences

- **Easier:**
  - Silas can talk first and review the week without running into a wall.
  - A second owner sets their own caps without a code change.
  - A turn that stays on Haiku costs about a twentieth as much per token.
- **Harder:**
  - Haiku is weaker at analysis across days and at careful edits, so the signals that move a turn up to Sonnet have to be right. `/think` forces Sonnet when they aren't.
  - Choosing tools per message can miss one. The fallbacks cost a little, and sending everything remains the last resort.
- **Watch:**
  - With no lifetime cap, the monthly cap is the only ceiling. The warning at 80% and the spend by feature are how the owner sees a drift early.
  - The prices in `pricing.ts` are a copy of the provider's. A price change makes every estimate here wrong until the file is updated.
- **Revisit if:**
  - a month regularly ends near the cap although every rule here is in place;
  - model prices or names change enough to change the routing.

## Alternatives considered

- **Keep Sonnet for every turn** (today): simple, but about 20 times Haiku's price per token.
- **Haiku only:** the cheapest, but weaker on analysis across days and on careful edits.
- **Let the model move itself up,** with a "hand over" tool: not deterministic, and it costs an extra round.
- **A separate AI agent per portal:** more prompts and more calls. The owner chose one brain with a charter per portal (#142, ADR-0022).
- **Tool search with deferred tools, or embeddings:** the first is driven by the model and the second needs an index. Names and aliases are free, and good enough to start.
- **Raising caps automatically near the end of a month:** never. A cap that moves by itself is not a cap.
- **Keeping a lifetime cap, set higher:** it would still stop Silas on some future day for no reason the owner chose. The monthly cap already bounds the spending.
