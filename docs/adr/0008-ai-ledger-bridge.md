# 0008. One AI cost ledger shared with v0.1 during the migration

- Status: Accepted; cap amounts superseded by [0023](0023-ai-budget-and-routing.md)
- Date: 2026-11-01
- Deciders: Benny

> **Since M8 (2026-11-05):** the shared ledger is over. Core's ledger is SQLite only, and `cli ai import-ledger <file>...` brings v0.1's jsonl files in once, as planned below: it skips `core:` lines, which `ai_usage` already has, and is safe to run again. The reservation rule stands.
>
> **Since ADR-0023 (2026-11-05):** the caps are per-home settings with new defaults: $1 a day, $15 a month, no lifetime cap and $0.50 a day per caller. The reservation rule stands.

## Context

The owner's AI spending caps are **$1/day, $5/month and $5 total**, plus caps per caller. They must not be raised or bypassed without the owner's OK.

The legacy gateway (`hub/ai/gateway.mjs`) appends one line per call to `data/ai-usage.jsonl`. Each line records tokens only. `spend()` re-reads that file and the Grok-era `data/xai-usage.jsonl` on every call and prices them from `hub/ai-config.json`. Legacy widgets will keep calling that gateway until each is ported, so for months two systems will be spending against the same caps.

## Decision

- **A `Ledger` interface** in core, with two implementations.
- **LegacyJsonlLedger** (during the migration):
  - It counts both legacy jsonl files at legacy prices.
  - It appends core's own calls in exactly the legacy line shape:
    - `prompt_tokens` includes cache reads and cache writes, as legacy expects;
    - `source` is `"core:<plugin>"`;
    - an extra `usd` field, which legacy ignores;
    - CRLF line endings.
  - Legacy therefore counts core's spend and core counts legacy's.
- **Caps are enforced by reservation:**
  1. Under an in-process lock, reserve the worst-case cost: estimated input times the input price, plus `max_tokens` times the output price.
  2. Refuse the call if any cap would be crossed.
  3. After the call, settle with the real cost.

  Across the two processes, the overshoot is bounded by legacy's limit of 2 concurrent calls; this is documented, not hidden.

- **SqliteLedger** (once the last legacy widget that calls AI is retired, at M8 at the latest):
  - Both jsonl files are imported.
  - Cost is stored in USD at call time, so a later price change never rewrites history (legacy reprices on every read).
- **Dev and test:**
  - Tests use a fake Anthropic client and an in-memory ledger.
  - Real checks use the dev key (`secrets\anthropic-dev.key`, with its own limit in the Claude Console).
  - Only the explicit bridge check writes to the legacy ledger.

## Consequences

- The caps stay honest across both systems for the whole migration.
- The legacy line format becomes a contract until M8, with a test that pins it.

## Alternatives considered

- **Route core's AI calls through the legacy gateway:** that couples core to legacy and to its OpenAI-shaped API.
- **Separate caps per system:** effectively doubles the owner's budget without the owner's OK.

## Implementation notes (M1.6, 2026-11-02)

- **Input estimate:** the worst case uses the API's free token count plus 5%, priced at the cache-write rate when caching is on.
- **Broken-off calls:** a call that breaks off after the API accepted it is charged its worst case. One refused with an HTTP error, or cut off before the response began, is charged nothing.
- **Both ledgers from the start:** during the migration, core also records its own calls in the `ai_usage` table as a detailed copy. The caps still count the legacy files, so M8 only imports the jsonl lines and drops the legacy ledger.
- **Caps:** core applies the lower of its own caps and those in `hub/ai-config.json`. It adds a default per-plugin cap of $0.50 a day, which is a lowering and so needs no OK.
- **Parity:** pinned by tests (the legacy line shape, and `legacyCost()` as a port of the gateway's `costOf()`). A smoke run with a fake client also checked core's line against the gateway's own `costOf()` and `hub/ai-config.json`: the costs were equal, and so were the prices for all three models core offers.
- **Real-call check (2026-11-02):** one real call on the dev key, from the bundled core running beside the v0.1 hub: `example.ask` on `claude-haiku-5-5`, 31 input tokens and 4 output tokens.
  - Core recorded $0.0000051.
  - The hub's own pricing of the line core appended gave the same figure, a difference of 0.
  - The hub's `/ai/usage` counted it under `core:example`, and the line ended with CRLF.
  - Before the call, core's totals for the day, the month and all time matched the hub's exactly.
