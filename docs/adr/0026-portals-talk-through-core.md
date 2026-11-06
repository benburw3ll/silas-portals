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
- `scripts/lib/check-plugins.ts` checks each plugin alone (`new PluginRegistry([def])` in `checkDefinition()`). `checkFiles()` refuses Node and server imports in widget code, but not an import of another plugin. Plugins share one `ctx.db`; `pnpm check` refuses only creating a table without the plugin's prefix.
- `PluginHost.call()` knows `via`, whom a call is for (#138), but not who calls. A portal switched off in the home (#201) already answers `409 portal_off` (`registry.offPlugin()`).

## Decision

**Names only, through core.** A portal reaches another only by action and event names, through core. It never imports another plugin's files, its contract included, and never reads or writes another portal's tables. The caller parses what it gets with its own zod schema; core has already checked it against the target's contract.

**Declared up front.** `PluginManifest` gains two lists. They are ADR-0006's "permissions" for portal-to-portal access:

- `listens`: exact topics of other portals' events (`["ring.ding"]`), or events core declares, such as `core.alertAnswered` (#109).
- `uses`: exact names of other portals' actions (`["hue.lightFor"]`).
- No wildcards and no own names. `uses` never names `assistant.*` or `core.*`.

**Listening.** A plugin declares `definePlugin({ listeners })`, each one a topic and a `run(event, ctx)` (#156). A listener may name only its plugin's own events or its `listens`. There is no `ctx.subscribe`: a `ctx` lives for one call, and declared listeners can be checked at load and listed.

**Delivery** (#156, a new `apps/core/src/events/delivery.ts`):

- **Async.** `emit` only queues. Listener code never runs inside the emitter's call or under its time limit. Each listener gets its own context, signal and time limit, 30 seconds by default, like `DEFAULT_ACTION_TIMEOUT_MS` (`packages/sdk/src/action.ts`).
- **At most once, in memory.** No outbox: events still queued when core stops are lost. An event says that state changed, and the state stays readable through the emitter's actions. Listeners still tolerate a repeat.
- **Order.** Each listener gets events in publish order, one at a time. Listeners run independently; there is no global order.
- **Failures.** A throw is logged with the plugin, the topic and the error's name, never the payload, and that event is dropped for that listener, with no retry. After 10 failures in a row, the listener pauses for 10 minutes, with one warning.
- **Back-pressure.** At most 100 events wait per listener. A newer event of a retained topic replaces a waiting one of the same topic. When the queue is full, the oldest is dropped, with at most one warning a minute.
- Core's own subscribers that run no plugin code stay synchronous: the `/v1/events` stream (`http/routes/events.ts`) and #140's refresh of a portal's terms (`assistant/select.ts`). Automations (#109) use the listeners' queues.

**Calling.** `ctx.call(name, input)` (#157) runs the target through `PluginHost.call()`, with the same input and output checks, time limit, #201 switch and call watcher as any call. The target runs with its own context (tables, secrets, blobs, AI caller), so AI spend is charged to the portal that spends it. The call's signal includes the caller's. A refusal comes back as `ActionError` with the target's code, and a target that is switched off as `portal_off` (409), as `PluginHost.call()` answers today. `PluginHost.call()` gains a `caller` (a kind and an id) beside `via`. Every call made by a portal or an automation leaves an audit row with metadata only: time, caller, action, outcome, duration and cause, never the input or output (#157).

**Who may call whom**

- **A portal:** only the actions in its `uses`, and only the events in its `listens`, besides its own.
- **A widget window:** its token `plugin:<id>` may also call `<id>`'s `uses` and subscribe to its `listens`, and nothing else. No new scope strings.
- **Silas and MCP:** core itself, so no `uses`. They call `PluginHost.call()` with `via: 'assistant'` (`assistant/loop.ts`, `confirm/held.ts`) or `'mcp'`, under #140's selection and the owner's `may` (ADR-0025).
- **Automations:** any registered action except `assistant.*`, `core.*`, those marked `automatable: false` and those the owner set to `never`; an `ask` action waits for the owner's OK (#109, ADR-0025). A portal's default automations name only its own events and actions, or its `listens` and `uses`.
- **`may` holds on every path.** `ctx.call` checks the target's `may` as Silas's tool loop does: `never` refuses; `ask` runs only when the cause began with the owner (a widget, a command, a message), never from a job or a listener; `auto` runs. A write one portal makes in another without the owner is therefore an automation the owner switched on, not hidden code. Until #143 builds `may`, review.
- **An off portal** (#201): calls to it fail cleanly with `portal_off`, and none of its listeners run. A declared target whose plugin isn't loaded (dev-only, or off) is logged once at startup; core still starts.

**Loop safety.** Every delivery and call carries a cause: an origin id, a depth, the chain of listeners and automations it passed through, and the origin's `via`.

- A job, an HTTP call, a Telegram message or the assistant starts a fresh cause. An emit or call from a context made for a listener or an automation carries that cause one level deeper.
- At depth 5, events still reach widgets but no listener or automation, with one warning.
- The same automation twice in one chain is a cycle and is stopped. Loops through a poll (a fresh cause) are caught by rate limits (#158).
- The origin's `via` travels down the chain, so what an assistant turn or an automation starts never reaches AI further on: those contexts get the refusing `ctx.ai` that `NO_AI` in `apps/core/src/ai/service.ts` already gives `assistant`, `mcp` and `automation`.
- The cause stays off the WebSocket, which sends only topic, payload, time and sequence number.

**Events are contracts**

- **Sensitivity.** Until #112, payloads carry ids, kinds, counts, times and state, never personal values, as `weight.updated`, `gratitude.updated` and `quit-that.updated` already do (their `contract.ts`). With #112, each event declares its sensitivity class, which travels with it, and anything that forwards a payload to a door or to the AI is checked against #112's settings. Automations never forward payload values: their alert text is fixed text the owner wrote.
- **Versioning** (rule 9 in `AGENTS.md`). Action and event names are public. `defineAction` and `defineEvent` may list `aliases`; the registry resolves them for calls, listeners, widget subscriptions and stored automations, and `check-plugins` warns when a manifest still names one. A change under one name is additive only (new optional fields). A breaking change gets a new name, and the old action stays as a thin adapter until no manifest or automation names it.

**Where each rule is enforced**

| Rule                                                                  | Where                                                        | Built in   |
| --------------------------------------------------------------------- | ------------------------------------------------------------ | ---------- |
| A plugin emits only its own events                                    | Run time, `ctx.emit` throws (`host.ts`)                      | Today      |
| A plugin's tables carry its prefix                                    | `pnpm check` (`checkFiles()`)                                | Today      |
| A listener names only its own events or `listens`                     | Registry at load: core won't start                           | #156       |
| Every `listens` and `uses` name exists in some plugin                 | `pnpm check`, all plugins together; startup logs the missing | #156       |
| No import of another plugin's folder or package                       | `pnpm check` (`checkFiles()`, `importsOf()`)                 | #156       |
| `ctx.call` names only `uses`                                          | Run time: throws, a bug, like `emit`                         | #157       |
| A widget token reaches only its portal, `uses`, `listens`             | Run time, `http/routes/actions.ts` and `events.ts`           | #156, #157 |
| `may` on `ctx.call` and automation steps                              | Run time                                                     | #143       |
| The depth limit; cycles and rate limits                               | Run time                                                     | #156, #158 |
| No raw SQL on another portal's tables; no personal values in payloads | Review, and the create-plugin skill                          | Today      |

## Consequences

- The doorbell example works with no AI once #156, #157 and #109 land, and every link between portals is listed in a manifest, where the owner and `pnpm check` can see it.
- ADR-0005's "last value per topic" now reads "per retained topic, in memory"; ADR-0006's "permissions" are `listens` and `uses`. #205's named events follow this shape.
- **Harder:** every use of another portal is declared, a rename needs an alias, and a listener must tolerate a lost or repeated event.
- **To watch:** dropped-event and paused-listener warnings. Revisit the outbox if a portal needs every event.

## Alternatives considered

- **Direct imports between plugins:** they skip input and output checks, time limits, audit and per-portal AI caps, break when a portal is off, and the owner can't see or switch them.
- **Reading another portal's tables:** skips contracts; a schema change breaks readers silently, against ADR-0012's "each plugin uses its own tables", and leaves no handle for sensitivity classes.
- **Everything through Silas:** an AI call per event under the caps, slow, not deterministic, and only while Silas runs.
- **Loopback HTTP with a token per plugin:** the same checks with more moving parts, inside one process.
- **Subscriptions made at run time (`ctx.subscribe`):** a subscription would leak or vanish with its `ctx`, and couldn't be checked at load.
- **Durable, at-least-once delivery with an outbox:** more tables and idempotent listeners everywhere, for events that only say "state changed".
- **`ctx.call` ignoring `may`:** simpler, but a portal's listener could write to another portal with no switch the owner can see.
