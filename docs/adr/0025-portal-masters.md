# 0025. Portal masters: one brain, a charter per portal

- Status: Accepted
- Date: 2026-11-06
- Deciders: Benny, drafted by Claude
- Records: #142, the first decision of the milestone N3, "Every portal is born connected"

## Context

Silas is to coach the owner on focus, routines and habits: talk first, use the lights as cues, learn patterns and propose its own rules, while staying inside the AI caps (ADR-0023). Each portal knows its own area best, such as what a good day looks like and which of its actions are safe, but nothing records that today:

- Silas knows a portal by its manifest's one-line description and its tools (`toolGroups()` in `apps/core/src/assistant/prompt.ts`).
- The only fact per action is `mutates` (`packages/sdk/src/action.ts`). #86 uses it to hold calls from old messages (`runTurn()` in `apps/core/src/assistant/loop.ts`).
- The owner's only control is a switch per tool (`AssistantSettings.tools` in `apps/core/src/assistant/settings.ts`, where only `false` is stored).

Since #140 (PR #241), a message carries only the tools of the portals it touches. `touchedPortals()` in `apps/core/src/assistant/select.ts` picks them from the portals' names, the manifests' `keywords` and the plugins' `terms` hooks, then from the chat's last turn, and only then with one small Haiku call. For the same settings and portals, the tools and the system prompt are the same byte for byte, so consecutive messages read the cache (`Assistant.prompt()` in `apps/core/src/assistant/assistant.ts`). Whatever a portal adds to the prompt has to keep that.

## Decision

**A charter, not an agent**

- A portal master is data plus two small hooks that a plugin declares. Silas is the only part that thinks: one model call per round, however many portals a turn touches. A master never calls AI and never talks to another master.
- "Portal" and "door" mean what ADR-0022 says. "Portal master" is defined under "Terms" in `AGENTS.md`.

**Where it lives**

- **The charter is data,** in an optional `master` field on `PluginManifest` (`packages/sdk/src/manifest.ts`), built with `defineMaster()` from a new `packages/sdk/src/master.ts`. Widgets and the hub import the manifest, so the charter stays data only; `scripts/lib/check-plugins.ts` already refuses Node and server imports there.
- **The hooks are code,** beside `terms` in `definePlugin()` (`packages/sdk/src/plugin.ts`): `knows: { dailyLine(day, ctx), met?(want, day, ctx) }`.
- **The plugin ships defaults; the owner owns the values.** Wants, `may` overrides, nudge switches and budget shares, automation switches and the memory switch are `settings` rows (owner `masters`, key = the plugin id), read leniently the way `apps/core/src/alerts/settings.ts` reads alert options. A plugin can't change them at run time.
- Every portal that isn't `devOnly` has a master and a `dailyLine`, and `pnpm check` refuses one without them (#143).

**The six parts**

| Part        | What it holds                                                                                                                     | Shipped as                                   |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| **knows**   | Catalog entries (#106); `dailyLine(day)`, one line of at most 140 characters or null; an optional `met(want, day)`, true or false | Hooks: deterministic, its own tables only    |
| **wants**   | Goals as a zod object. Each field is a number, a switch, an enum or a time of day (`HH:MM`), with a `.describe()`                 | Every field "no goal" (`null` or off)        |
| **watches** | Default automations in #109's shape                                                                                               | Off; empty until #109                        |
| **nudges**  | Nudge definitions in #145's shape, or an end-of-day check-in that only the evening wrap-up offers, as a button (#147)             | Off                                          |
| **may**     | `auto`, `ask` or `never` for each of the plugin's own actions                                                                     | Unlisted: read actions `auto`, writes `ask`  |
| **learns**  | Whether memory facts may be filed under the portal (#150), and which of its nudges' outcomes are tracked (#146)                   | The plugin's choice; the owner's switch wins |

**Who changes what**

- The plugin's code ships the defaults (#143). The owner edits the values in the hub or with the `cli` (#143).
- Silas, a portal's own code and the weekly review (#110) can only propose, through the inbox (#148). Nothing they start changes a master's values, a rule or a memory fact without the owner's OK.
- The owner's explicit asks ("from now on…", "remember…") still save directly, as `assistant.rules` does today.

**Only the masters a message or job touches**

- A message loads the masters of the portals in `Selection.ids` from `touchedPortals()`: the same portals whose tools it carries, picked once before the first round and never changed inside the tool loop. When the selection is `all`, every master loads. There is no second selection and no second router call.
- A portal that isn't picked keeps its one line in the prompt, marked "tools not attached to this message" (`NOT_ATTACHED`), and no master text.
- A job that starts a Silas turn names its portals itself and skips the router. The morning brief (#147) reads every portal's daily line, with no tools and no charters.

**The cached prefix holds**

- Core renders a master's prompt text from the charter and the owner's values. A plugin supplies no free prompt text. Wants with no goal are left out, and of `may` only the `ask` actions are named (`never` actions aren't tools at all).
- The rendered masters go in the system prompt after the fixed text (the rules, and the coach text from #144), in the plugins' order. Nothing in them depends on the time or the message, so the same settings and portals still give a byte-identical system prompt, which #140's test checks. An owner's edit rewrites the cache once, as a rule edit does.
- What changes during the day goes in the user turn, after the date and time that `userTurn()` writes: each touched portal's daily line for today, which of its wants are met so far, and its open nudges.
- A rendered master is at most 1,200 characters, and a portal's part of the user turn at most 400. Core cuts longer text at a line end and logs the plugin's id, never the text.

**What `may` means**

- `mutates` stays a fact about the action: it changes something. `may` is the owner's permission on top of it, and it replaces the tool switches: a stored `tools: { "<action>": false }` reads as `never`.
  - `never`: never offered as a tool, and an automation that uses it can't be saved.
  - `ask`: runs when the owner asked for it in a fresh message; that request is the OK. In a turn Silas starts (a job, a nudge, the daily turns), the call is held for a one-button OK with #86's Run button. In an automation, the step waits for the same OK (#157).
  - `auto`: runs from the owner's messages, from turns Silas starts and from automations.
- **#86 still holds every `mutates` call in an old message, whatever `may` says.** A message's age is about whether the owner still wants it, not about permission.
- Core enforces `may` in Silas's tool loop (`toolGroups()` and `runTurn()`) and in automations (#109, #157). Plugins don't enforce it themselves.

**What `learns` may store**

- Facts filed under the portal, in #150's memory: short text that the owner sees, edits and can forget in the hub. A portal reads only its own facts, read-only. Only core and Silas read across portals.
- Counts of the outcomes of its nudges (#146), per nudge and day, never the text of a message.
- A fact that Silas, a portal or the weekly review learns is a proposal first (#148). Only the owner's own "remember…" saves directly.
- Nothing learned changes behaviour by itself. Wants, `may`, nudges and automations change only through the owner's edit or an approved proposal: Silas never changes its own behaviour silently.
- With a portal's memory switch off, nothing is filed under it and nothing of it is recalled.

**The budget**

- **Masters add no AI calls.** Core calls `dailyLine` and `met` with a context whose call is `via: 'assistant'` or `via: 'automation'`, both in `NO_AI` in `apps/core/src/ai/service.ts`, so an AI call from a hook is refused. Daily lines, `met` checks, nudges and their outcomes are deterministic.
- AI runs only in Silas's own turns: chat, the two daily turns (#147) and the weekly review (#110), under the home's caps (ADR-0023), which no master, proposal or plugin can change.
- The only new cost is the masters' text in a turn's prompt, charged to that turn's feature as today, and bounded by the selection and the limits above.

**Left to other issues**

- #143: the SDK types, `defineMaster()`, the startup and `pnpm check` checks, the settings rows, `/v1/masters`, `cli masters`, the hub's card and a minimal master for every existing portal.
- #144: Silas's coach voice, the fixed text and how a rendered master is worded.
- #145: the nudge service, with the ladder, quiet hours, the daily budget and each portal's share.
- #148 (the proposals inbox), #150 (memory), #146 (nudge outcomes), #108 (storing daily lines), #109 and #157 (automations and their `may` checks), and #155 (how portals reach each other).

## Consequences

- **A new portal says in one place** what it knows, what a good day is, what it may do and what it learns, and the owner tunes all of it without code.
- **The cost of a turn grows with the portals a message touches,** not with how many are installed, and there is still one model call per round.
- **Core enforces it all:** `may`, quiet hours, the nudge budget and memory scope. A plugin can't do more than its master and the owner's values allow.
- **Harder:** every portal needs a `dailyLine` with a test, and the hub's "What it can do" card changes from switches to three choices per action.
- **To watch:**
  - a selection of `all` (`/think`, follow-ups, a failed router) loads every master; the spend by feature (#137) shows whether that matters;
  - masters that often hit their 1,200 characters, or that need words only the owner could write, would mean the shape is wrong;
  - an `ask` action held in a turn Silas starts is one more button for the owner; if those pile up, the defaults are too strict.

## Alternatives considered

- **A separate agent per portal,** with its own prompt and model call, talking to Silas: the cost grows with every portal, the agents can disagree, and insight across portals is split up. ADR-0023 turned it down too.
- **No masters, with everything in Silas's prompt:** the prompt grows with every portal, and goals, nudges and autonomy have no structure that core can enforce.
- **Masters as free text the owner writes:** core would have nothing to enforce or test.
- **Each plugin nudges on its own:** every plugin would rebuild budgets and quiet hours, and the owner would have no one place to tune them. ADR-0015 turned down the same for alerts.
- **The charter in a file of its own,** found by core apart from the manifest: one more thing to find. The hub and widgets already read the manifest, and a plugin may still keep its charter in its own file and import it there.
- **A second selection for masters:** two answers to the same question could differ. One selection keeps a portal's tools and its master together.
- **Today's daily line and open nudges in the system prompt:** simpler, but they change several times a day, and each change would rewrite the cache. They go in the user turn instead, like the time.
- **Letting `auto` skip #86's hold:** a stale "turn it off" sent hours earlier is exactly the case #86 exists for. This narrows #143's "`auto`: runs" for old messages.
- **No length limit on a rendered master:** one wordy portal would make every turn that touches it dearer. The 1,200 and 400 characters are defaults taken here; #144 may tune them once real masters exist.
