# 0086. The timeline is a copy each portal rewrites by the day

- Status: Accepted (2026-12-03, in the pull request that builds it)
- Date: 2026-12-03
- Deciders: the owner (#105, the shared timeline of O6); drafted by Claude
- Amends: [0085](0085-big-portals-load-everyday.md) decision 3 (decision 8 here: Silas's query tools may go deferred). The rest of it stands.

## Context

Silas's questions across portals (#107's query tools, the daily summary #108, the rest of O6) need every portal's numbers and moments in one shape: a weight, a strain score, a meal logged, a nudge done. Each portal keeps its own tables in its own shape (ADR-0012), and portals reach each other only through core (ADR-0026). #105 adds the shared timeline; #106's data catalog already has `metric` and `event` entries for it, each with a unit.

## Decision

1. **A copy, rewritten by the day.** A portal derives one owner day's rows from its own tables and rewrites that day whole: `ctx.timeline.rewriteDay(day, write)` replaces everything the portal holds for the day, its metrics and its events, in one transaction. A backfill is the same function run over every day the portal has, so a run twice leaves the same rows. `metric(name, day, value)` upserts one value and `event(kind, { at })` adds one moment (on `ctx.dayOf(at)`), for a portal that writes as it goes; `read` reaches only the portal's own rows and `clear` drops a range of them.
2. **Two core tables.** `timeline_metrics` holds one number per portal, metric, subject and owner day; `timeline_events` one row per moment, with its UTC `at`, its day, and an optional number and unit, its id a UUIDv7 from `at`. `metric` and `kind` hold the short name, and the catalog entry is `<id>.<name>`. `subject` is `''` (the portal itself) or an id, never a name. Numbers, ids and kinds only: no text, so nothing personal beyond what the numbers say. Each is in core's data catalog, classed per row by its entry. A row carries `updated_at` and no `created_at` (ADR-0020 rule 5): a rewrite replaces rows, so when one was first made says nothing.
3. **The catalog is the gate.** A write is refused unless the portal's `knows.data` has a `metric` or `event` entry of that name, and the row's unit is the entry's. Non-finite values, days that aren't calendar days and subjects that aren't ids are refused. `fakeContext()` refuses the same way, from the same SDK checks. `pnpm check` refuses a string-literal name with no entry of its kind, a portal with entries and no backfill, and a backfill with no entries; a computed name is caught only when it runs.
4. **The backfill hook.** `definePlugin({ timeline: { backfill(ctx, { from?, to? }) } })`. Core runs it once per home for each running portal that has one, in the background after it starts, and records that in `settings`; a portal switched on later runs at the start the switch brings, and a failure is logged and tried at the next start. `cli timeline backfill <id> [--from] [--to]` runs it again. It runs as a job does, with no AI.
5. **Core's reads.** `Timeline.series` (a metric's days), `events` (a kind's moments), `eventCounts` (a kind's count per day), `subjects` (the ids a kind has rows for) and `kinds` (every declared metric and kind of the running portals, with unit, class, rows and first and last day) are core's alone; no portal reads another's rows.
6. **Retention.** `core.auditTrim` drops events more than 400 days old; metrics stay. There is no delete-a-portal's-data path yet (#116); when it lands, it deletes the portal's timeline rows too.
7. **A new unit, `score`:** a number on its source's own scale, such as a strain score.
8. **Silas's four query tools go deferred on a turn that searches, unless the message reads as a pattern question** (#107). `assistant.timeline`, `assistant.trend`, `assistant.compare` and `assistant.correlate` ride behind the tool search, named on core's own line after "more found by search", on a turn that already sends the search; `looksLikePattern()` (a fixed list of words such as "compare", "trend", "on days when", "average") loads them whole, and a turn with no search loads them whole too. This amends ADR-0085 decision 3, core's own tools are never deferred. Why: every loaded tool rides on every message, and the four are a pattern question's tools, rarely an ordinary turn's. A turn that sends no search keeps them loaded because deferring them there would add the search tool and its reservation (ADR-0058 decision 7) to that turn.

## Consequences

- A portal's writer is one pure function of its own tables and a day. A late edit, a delete or a correction is one rewrite of that day, never a diff to work out.
- The timeline can always be rebuilt from the portals: losing it loses nothing.
- Every portal with metric or event entries must give a backfill, so its history is in the timeline from its first start.
- The writers themselves are each portal's own work, in their own issues.

## Alternatives considered

- **Incremental writes per action** (each action adds or adjusts its rows): every edit and delete path must also fix the timeline, and a missed one drifts for good. Rewriting the day is one path for all of them.
- **A core-side reader of portal tables:** core would read every portal's tables in their own shapes, against ADR-0026's rule that portals talk through core only, by names.
- **One wide table** for metrics and events: half its columns empty on every row, and a metric's day key and an event's moment need different keys and indexes.
