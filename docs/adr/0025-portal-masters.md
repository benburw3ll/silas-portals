# 0025. Portal masters: one brain, a charter per portal

- Status: Accepted
- Date: 2026-11-06
- Deciders: Benny, drafted by Claude
- Records: #142, the first decision of the milestone N3, "Every portal is born connected"
- Amended in part by: [0082](0082-a-ticked-save-is-the-ok.md), for an automation's own call under `ask`

## Context

Silas is to coach the owner on focus, routines and habits, inside the AI caps (ADR-0023). Each portal knows its own area best, but nothing records that today. Silas knows a portal by its one-line description and its tools (`toolGroups()` in `apps/core/src/assistant/prompt.ts`). The only fact per action is `mutates` (`packages/sdk/src/action.ts`), which #86 uses to hold calls from old messages (`runTurn()` in `apps/core/src/assistant/loop.ts`). The owner's only control is a switch per tool (`AssistantSettings.tools`).

Since #140 (PR #241), a message carries only the tools of the portals it touches, picked by `touchedPortals()` in `apps/core/src/assistant/select.ts`. For the same settings and portals, the tools and the system prompt are the same byte for byte, so consecutive messages read the cache (`Assistant.prompt()` in `apps/core/src/assistant/assistant.ts`). Whatever a portal adds has to keep that.

## Decision

**A charter, not an agent.** A portal master is data plus two small hooks that a plugin declares. Silas is the only part that thinks: one model call per round, however many portals a turn touches. A master never calls AI and never talks to another master. "Portal" and "door" mean what ADR-0022 says.

**Where it lives**

- **The charter is data,** in an optional `master` field on `PluginManifest` (`packages/sdk/src/manifest.ts`), built with `defineMaster()` from a new `packages/sdk/src/master.ts`. Widgets and the hub import the manifest, so it stays data only.
- **The hooks are code,** beside `terms` in `definePlugin()` (`packages/sdk/src/plugin.ts`): `knows: { dailyLine(day, ctx), met?(want, day, ctx) }`. Each has 1 second, like `terms` (`TERMS_TIMEOUT_MS`). A hook that is late or fails is left out, and core logs the plugin's id only.
- **The plugin ships defaults; the owner owns the values:** wants, `may`, nudge switches and shares, automation switches and the memory switch, as `settings` rows (owner `masters`, key = the plugin id), read leniently as `apps/core/src/alerts/settings.ts` reads alert options. `masters` joins `RESERVED_IDS` (`apps/core/src/plugins/registry.ts`). Plugins share one `ctx.db` (`apps/core/src/plugins/host.ts`), so "a plugin can't change them" holds by review until that changes.
- Every portal that isn't `devOnly` has a master and a `dailyLine`, and `pnpm check` refuses one without (#143).

**The six parts**

| Part        | What it holds                                                                                                                                                          | Shipped as                                      |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| **knows**   | Catalog entries (#106); `dailyLine(day)`, one line of at most 140 characters or null; an optional `met(want, day)`, true or false                                      | Hooks: deterministic, its own tables only       |
| **wants**   | Goals as a zod object. Each field is a number, a switch, an enum or a time of day (`HH:MM`), with a `.describe()`. A portal reads its own through `ctx.wants()` (#683) | Every field "no goal" (`null` or off)           |
| **watches** | Default automations in #109's shape                                                                                                                                    | Off; empty until #109                           |
| **nudges**  | Nudge definitions in #145's shape, or an end-of-day check-in that only the evening wrap-up offers, as a button (#147)                                                  | Off                                             |
| **may**     | `auto`, `ask` or `never` for each of the plugin's own actions                                                                                                          | Read actions `auto`; writes `ask`, never `auto` |
| **learns**  | Whether memory facts may be filed under the portal (#150), and which of its nudges' outcomes are tracked (#146)                                                        | The plugin's choice; the owner's switch wins    |

Nothing that writes ships as `auto`, in line with rule 12 in `AGENTS.md`: what a portal ships starts off. So #143's example of `hue.set` as `auto` ships as `ask`.

**Who changes what**

- The owner edits the values in the hub or with the `cli` (#143).
- Silas, a portal's own code and the weekly review (#110) can only propose wants, nudges, automations and memory facts, through the inbox (#148). Nothing they start changes behaviour without the owner's OK.
- **`may` changes only by the owner's own edit,** never through a proposal.
- The owner's explicit asks ("from now on…", "remember…") still save directly, as `assistant.rules` does today.

**Only the masters a message or job touches**

- A message loads the masters of `Selection.ids` from `touchedPortals()`: the portals whose tools it carries, picked once before the first round. There is no second selection and no second router call.
- Today `portalsOf()` in `assistant.ts` offers selection only portals with a switched-on tool. #143 widens it to every portal that is on and has a master; one with no tools brings its master and no tools.
- A portal that isn't picked keeps its one line in the prompt, marked `NOT_ATTACHED`, and no master text.
- A job that starts a Silas turn names its portals itself and skips the router. The morning brief (#147) reads every portal's daily line and wants, with no tools and no rendered masters.

**The cached prefix holds**

- Core renders a master's prompt text from the charter and the owner's values. A plugin supplies no free prompt text. Wants with no goal are left out, and of `may` only the `ask` actions are named.
- The rendered masters go in the system prompt after the fixed text (the rules, and #144's coach text), in the plugins' order. Nothing in them depends on the time or the message, so the same settings and portals still give a byte-identical system prompt, which #140's test checks. An owner's edit rewrites the cache once, as a rule edit does.
- What changes during the day goes in the user turn, after the date and time from `userTurn()`: each touched portal's daily line for today, which wants are met so far, and its open nudges.
- **Limits per turn:** all rendered masters together at most 4,800 characters, and all user-turn parts at most 1,600. One master gets at most 1,200 and 400 of them; when the selection is `all`, the totals are shared equally among the masters it loads. Core cuts longer text at a line end and logs the plugin's id, never the text.

**What `may` means**

- `mutates` stays a fact about the action: it changes something. `may` is the owner's permission on top of it, and it replaces the tool switches: a stored `tools: { "<action>": false }` reads as `never`.
  - `never`: never offered as a tool, and never run.
  - `ask`: runs when the owner asked for it in a fresh message; that request is the OK. **In a turn Silas starts, a write runs only if the owner set `auto`;** an `ask` call is held for #86's Run button. An automation step waits for the same OK (#109).
  - `auto`: runs.
- **#86 still holds every `mutates` call in an old message, whatever `may` says.** A message's age is about whether the owner still wants it, not about permission.
- **Core checks `may` whenever an action runs,** not only when it is offered or saved: in Silas's tool loop, when #86's Run button is pressed (`apps/core/src/confirm/held.ts` re-checks only the tool switch today), in automations as they run (#109), and on the MCP door (#102). #143 builds it. Plugins don't enforce it themselves.

**What `learns` may store**

- Facts filed under the portal, in #150's memory: short text that the owner sees, edits and can forget in the hub. A portal reads only its own facts. Only core and Silas read across portals.
- Counts of its nudges' outcomes (#146), per nudge and day, never the text of a message.
- A fact that Silas, a portal or the weekly review learns is a proposal first (#148). Only the owner's own "remember…" saves directly.
- Nothing learned changes behaviour by itself: Silas never changes its own behaviour silently. With a portal's memory switch off, nothing is filed under it and nothing of it is recalled.

**The budget**

- **Masters add no AI calls.** Core calls the hooks with `via: 'assistant'` or `via: 'automation'`, both in `NO_AI` (`apps/core/src/ai/service.ts`), so an AI call from a hook is refused. Daily lines, `met` checks, nudges and outcomes are deterministic.
- AI runs only in Silas's own turns, under the home's caps (ADR-0023). The only new cost is the masters' text, bounded by the limits above.

**Left to other issues:** the SDK and the hub's card (#143), the coach voice and wording (#144), the nudge service (#145), the inbox (#148), memory (#150), outcomes (#146), daily lines (#108), automations (#109) and how portals reach each other (#155).

## Consequences

- **A new portal says in one place** what it knows, what a good day is, what it may do and what it learns, and the owner tunes it without code. Core enforces all of it.
- **A turn's cost grows with the portals a message touches,** up to the fixed limits, even when `all` loads every master.
- **Harder:** every portal needs a `dailyLine` with a test, and the "What it can do" card changes from switches to three choices per action.
- **To watch:** with many portals, `all` leaves each master little room; masters that often hit their limit would mean the shape is wrong; held `ask` calls piling up would mean the defaults are too strict.

## Alternatives considered

- **A separate agent per portal:** the cost grows with every portal, the agents can disagree, and insight across portals is split up. ADR-0023 turned it down too.
- **No masters, or masters as free text:** the prompt grows with every portal, and core has nothing to enforce or test.
- **Each plugin nudges on its own:** every plugin would rebuild budgets and quiet hours. ADR-0015 turned down the same for alerts.
- **Masters after the cached prefix, as #144 had it:** the tools already change with the selection, so keeping masters out of the prefix saves no cache writes. Rendered from settings only, they are cached with the rest.
- **Today's daily line and open nudges in the system prompt:** each change during the day would rewrite the cache. They go in the user turn, like the time.
- **Letting `auto` skip #86's hold:** a stale "turn it off" sent hours earlier is exactly the case #86 exists for.
- **`may` changes through proposals:** a suggestion to give Silas more autonomy is the one the owner should make unprompted.
- **No length limits:** one wordy portal would make every turn that touches it dearer. The numbers are defaults taken here; #144 may tune them.
