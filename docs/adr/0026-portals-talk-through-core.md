# 0026. Portals talk through core: declared events and actions

- Status: Accepted
- Date: 2026-11-06
- Deciders: Benny, drafted by Claude
- Records: #155, the second decision of the milestone N3, "Every portal is born connected". Amends ADR-0005 (events, aliases) and ADR-0006 (permissions).

## Context

The owner expects "the doorbell rings after dark, so the porch light turns on" to work with no AI. Today nothing joins two portals except Silas, and Silas runs only when the owner writes to it:

- A plugin's `ctx.emit` publishes only its own events: `PluginHost.context()` in `apps/core/src/plugins/host.ts` throws for any other topic. There is no `ctx.call` and no way for a plugin to listen.
- `EventBus.publish()` (`apps/core/src/events/bus.ts`) calls each subscriber synchronously, inside the emitter's call. It keeps the last value only of `retain: true` topics, in memory, so ADR-0005's "core keeps the last value per topic" holds only for those, until core restarts.
- `PluginManifest` (`packages/sdk/src/manifest.ts`) has no permissions, although ADR-0006 lists them. The only permission is the token scope `plugin:<id>` (`apps/core/src/auth/scopes.ts`), which `http/routes/actions.ts` and `http/routes/events.ts` check by the name's prefix.
- `packages/sdk/src/names.ts` and ADR-0005 promise an alias for a renamed name; `apps/core/src/plugins/registry.ts` has none.
- `scripts/lib/check-plugins.ts` checks each plugin alone (`new PluginRegistry([def])` in `checkDefinition()`). Plugins share one `ctx.db`: `checkFiles()` refuses a plugin table without the plugin's prefix and plugin code that touches core's `settings` or `ai_usage`, but not an import of another plugin or a read of its tables.
- `PluginHost.call()` knows `via`, whom a call is for (#138), but not who calls. An assistant, MCP or automation call gets a `ctx.ai` that refuses with a plain `Error` (`NO_AI` in `apps/core/src/ai/service.ts`), which the action turns into a 500. A portal that is off (#201) answers `409 portal_off` (`registry.offPlugin()`).
- `weight.updated`, `gratitude.updated` and `quit-that.updated` carry no personal values; `hue.updated` carries room names (`Room.name` in `plugins/hue/contract.ts`), which its widget shows.

## Decision

**Names only, through core.** A portal reaches another only by action and event names, through core. It never imports another plugin's files, its contract included, and never reads or writes another portal's tables. The caller parses what it gets with its own zod schema; core has already checked it against the target's contract.

**Declared up front.** `PluginManifest` gains two lists, ADR-0006's "permissions" for portal-to-portal access:

- `listens`: exact topics of other portals' events (`["ring.ding"]`), or events core declares, such as `core.alertAnswered` (#109).
- `uses`: exact names of other portals' actions (`["hue.lightFor"]`).
- No wildcards and no own names. `uses` never names `assistant.*` or `core.*`.

**Listening.** A plugin declares `definePlugin({ listeners })`, each one a topic and a `run(event, ctx)` (#156). A listener may name only its plugin's own events or its `listens`. There is no `ctx.subscribe`: a `ctx` lives for one call, and declared listeners can be checked at load.

**Delivery** (#156, a new `apps/core/src/events/delivery.ts`):

- **Async.** `emit` only queues. Listener code never runs inside the emitter's call. Each listener gets its own context, signal and time limit, 30 seconds by default, like `DEFAULT_ACTION_TIMEOUT_MS` (`packages/sdk/src/action.ts`).
- **At most once, in memory.** No outbox: events still queued when core stops are lost. Most events say that state changed, and the state stays readable through the emitter's actions. A lost one-off event, such as `ring.ding` (#205), stays lost: the automation it would start doesn't run. That is accepted for now. Listeners still tolerate a repeat.
- **Order.** Each listener gets events in publish order, one at a time. There is no global order.
- **Failures.** A throw is logged with the plugin, the topic and the error's name, never the payload, and that event is dropped for that listener, with no retry. After 10 failures in a row, the listener pauses for 10 minutes, with one warning.
- **Back-pressure.** At most 100 events wait per listener. A newer event of a retained topic replaces a waiting one of the same topic. When full, the oldest is dropped, with at most one warning a minute.
- Core's own subscribers that run no plugin code stay synchronous: the `/v1/events` stream and #140's refresh of a portal's terms (`assistant/select.ts`). Automations (#109) use the listeners' queues.

**Calling.** `ctx.call(name, input)` (#157) runs the target through `PluginHost.call()`, with the same input and output checks, time limit, #201 switch and call watcher as any call. The target runs with its own context (tables, secrets, blobs, AI caller), so AI spend is charged to the portal that spends it. The call's signal includes the caller's. `PluginHost.call()` gains a `caller` (a kind and an id) beside `via`.

- A refusal comes back as `ActionError` with the target's code. A target that is off comes back as `portal_off` (409), as `PluginHost.call()` answers today, not #157's `unavailable` (503): a dev-only portal and a switched-off one are both "off" (`apps/core/src/plugins/switches.ts`), and the owner can switch either on.
- **Audit:** every write (`mutates: true`) and every refused call made by a portal or an automation leaves a row with metadata only: time, caller, action, outcome, duration and cause, never the input or output. Reads aren't audited, so a listener that reads on each `usage.updated` (every minute) doesn't fill the table. Rows are kept 30 days (#157); the table's class is `general` (ADR-0020 rule 8).

**Who may run what**

- **A portal:** only the actions in its `uses` and the events in its `listens`, besides its own.
- **Writes need the owner.** When a chain began with a job or passes through a listener, `ctx.call` reaches only actions with `mutates: false`, whatever `may` says. Otherwise the target's `may` (ADR-0025) decides: `never` refuses; `auto` runs; `ask` runs only when the chain began with the owner's own widget click or Telegram command, and is otherwise refused with `needs_ok`. A portal never writes to another on its own: a write nobody asked for is an automation, which the owner sees and switches on (#109).
- **A widget window:** its token `plugin:<id>` may also call `<id>`'s `uses` and subscribe to its `listens`, and nothing else. No new scope strings.
- **Silas and MCP:** core itself, so no `uses`. They call `PluginHost.call()` with `via: 'assistant'` (`assistant/loop.ts`, `confirm/held.ts`) or `'mcp'`, under #140's selection and `may`.
- **Automations:** any registered action except `assistant.*`, `core.*`, those marked `automatable: false` and those set to `never`; an `ask` step waits for the owner's OK (#109). A portal's default automations name only its own events and actions, or its `listens` and `uses`.
- **An off portal** (#201): calls to it fail with `portal_off`, and none of its listeners run. A declared target that isn't loaded is logged once at startup; core still starts.

**Loop safety and AI.** Every delivery and call carries a cause: an origin id, the origin's kind (a `CallVia` value, or `job`, since a job has none), a depth, and the chain of listeners and automations it passed through.

- A job, an HTTP call, a Telegram command or message, MCP or the assistant starts a fresh cause.
- **Every `ctx.call` and every delivery to a listener or automation goes one level deeper.** At depth 5, events still reach widgets but no listener or automation, with one warning, and a `ctx.call` is refused with `loop`.
- For automations only, the same automation twice in one chain is a cycle and is stopped, and rate limits catch loops through a poll, which starts a fresh cause (#158).
- **No AI down a chain.** Listeners always get a refusing `ctx.ai`, and so does every context in a chain that began with the assistant, MCP or an automation, or passed through a listener. A job's or a widget's chain may use AI under the caps (ADR-0023). The refusal becomes `ActionError('no_ai')`, so it is an answer with a code, not a 500, and a listener that catches it isn't paused for it.
- The cause stays off the WebSocket, which sends only topic, payload, time and sequence number.

**Events are contracts**

- **Sensitivity.** Until #112, events other portals listen to (#205's named events) carry ids, kinds, counts, times and state, never personal values. `<id>.updated` serves the portal's own widget and may carry what the widget shows, within its table's class: `hue.updated`'s room names are `general` (ADR-0020 rule 8), so it stays. With #112, each event declares its class, which travels with it, and anything that forwards a payload to a door or to the AI is checked against it. Automations never forward payload values: their alert text is fixed text the owner wrote.
- **Versioning** (rule 9 in `AGENTS.md`). `defineAction` and `defineEvent` may list `aliases`; the registry resolves them for calls, listeners, widget subscriptions and stored automations, and `check-plugins` warns when a manifest still names one. A change under one name is additive only (new optional fields). A breaking change gets a new name, and the old action stays as a thin adapter until no manifest or automation names it.

**Where each rule is enforced**

| Rule                                                                                           | Where                                                             | Built in   |
| ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ---------- |
| A plugin emits only its own events                                                             | Run time, `ctx.emit` throws (`host.ts`)                           | Today      |
| A payload outside its event's schema is dropped and logged, not sent                           | Run time, `ctx.emit` (`host.ts`); `fakeContext()` throws in tests | #205       |
| A named event's payload is one closed object of ids, numbers, switches, enums, dates and times | Registry at load: core won't start; `pnpm check` runs it          | #205       |
| Every plugin has a named event, or says why not (`noNamedEvents`)                              | `pnpm check` (`namedEventPresenceProblems()`)                     | #205       |
| A plugin's tables carry its prefix; core's tables are core's                                   | `pnpm check` (`checkFiles()`)                                     | Today      |
| A listener names only its own events or `listens`                                              | Registry at load: core won't start                                | #156       |
| Every `listens` and `uses` name exists in some plugin                                          | `pnpm check`, all plugins together; startup logs the missing      | #156, #157 |
| No import of another plugin's folder or package                                                | `pnpm check` (`checkFiles()`, `importsOf()`)                      | #156       |
| `ctx.call` names only `uses`; `mutates`, `may` and `needs_ok`                                  | Run time                                                          | #157       |
| A widget token reaches only its portal, `uses`, `listens`                                      | Run time, `http/routes/actions.ts` and `events.ts`                | #156, #157 |
| `may` on Silas's tool loop / on automation steps                                               | Run time                                                          | #143, #109 |
| Depth limit (`loop`)                                                                           | Run time                                                          | #156, #157 |
| Cycles and rate limits, for automations only                                                   | Run time                                                          | #158       |
| No AI for assistant, MCP and automation calls                                                  | Run time, `ctx.ai` (`NO_AI`)                                      | Today      |
| No AI in listeners and down a chain; `no_ai` as an `ActionError`                               | Run time, `ctx.ai`                                                | #156, #157 |
| Audit rows for writes and refusals                                                             | Run time                                                          | #157       |
| No raw SQL on another portal's tables; no personal values in payloads                          | Review, and the create-plugin skill                               | Today      |

## Consequences

- The doorbell example works with no AI once #156, #157 and #109 land, and every link between portals is listed in a manifest, where the owner and `pnpm check` can see it.
- ADR-0005's "last value per topic" now reads "per retained topic, in memory"; ADR-0006's "permissions" are `listens` and `uses`.
- **Harder:** every use of another portal is declared, a rename needs an alias, a listener must tolerate a lost or repeated event, and a portal that wants to change another without the owner needs an automation.
- **To watch:** dropped-event and paused-listener warnings, and `needs_ok` refusals. Revisit the outbox if a portal can't lose a one-off event.

## Alternatives considered

- **Direct imports or reading another portal's tables:** they skip contracts, checks, audit and the owner's switch, and a change breaks the reader silently.
- **Everything through Silas:** an AI call per event, slow, not deterministic, and only while Silas runs.
- **Loopback HTTP with a token per plugin:** the same checks with more moving parts, inside one process.
- **`ctx.subscribe` at run time:** a subscription would leak or vanish with its `ctx`, and couldn't be checked at load.
- **An outbox with at-least-once delivery:** more tables and idempotent listeners everywhere, mostly for events that only say "state changed".
- **Letting `may: auto` cover writes from jobs and listeners:** an owner who sets `auto` for Silas would let every portal that `uses` the action write with it.
- **Auditing every call, or a sample of reads:** a listener on a per-minute event would fill the table with rows nobody reads.
