# Quit That

Habits the owner wants to quit or cut down on. The rule it supports: before each one, check in.

- **The check-in** is a click in the widget, or the habit's name (or an alias) sent alone to the bot. It shows:
  - today's count against today's limit;
  - when the last one was, and the usual gap;
  - a verdict, with the numbers behind it;
  - the pacing line: how long to wait to stay on the downward trend (below);
  - the easing line: whether the pull is easing, from the owner's own numbers (below), unless the habit's "Show easing in check-ins" is off;
  - the urges waited out today;
  - "If you wait": an approved finding from the evidence library (below); else a line from the owner's own numbers (below); else the benefits of waiting: the ones already earned since the last one, and the next ones, with how long to go.
- **Then a decision:** **Having one** logs a use; **I'll wait** logs an urge waited out; a habit with presets also has a button per preset, which logs a use with its amount. Nothing is logged until one is chosen, and each check-in logs once, however often its button is pressed. An entry can be undone for 30 minutes.

It is a new plugin, not a port of a v0.1 widget. It uses the Glass family.

## The widget

- **The header:** "Quit That", the habits' names joined with " · ", and a chip with the longest streak ("28 days"), whose tooltip says what it counts; at 0 there is no chip (#1278).
- **A row per habit:** a glyph, the name and its limit ("≤ 2 a day", "Measuring, day 3 of 7"), the last 14 days as small bars on one scale (good at or under the day's limit, bad over it, today in info, empty before the first entry and the plan), today's count and its change ("1 under", "2 over", "at the limit", a tick at a goal of 0; nothing while measuring). The bars come from `quit-that.history`.
- **A click on a row** opens today's card under it, one at a time: the verdict, the progress bar, the plan, the last use, **I want one** (the check-in), **Graphs** and ⚙ (the settings).
- **The last row,** "Add a habit", opens the new habit form.
- **One-line words** (`compact`, #295; nothing draws them since ADR-0039, when the rail's `line` glance took that place): the longest streak, and the first habit's count today ("Habit A · 3 today").

**The streak** (`status.streakDays` in `quit-that.dashboard`) is the number of ended days in a row, up to today, at or under each day's limit. It is 0 while measuring or tracking only, stops at a day over its limit, and doesn't count days before the plan started, so a new plan starts a new streak. Today counts once it ends.

## Graphs

**Graphs** on a habit's card opens its graphs (`ui/graphs.tsx`), with a 30 or 90 day switch and a way back to the card. They come from `quit-that.series`, which `server/series.ts` builds from the entries; there is no table of its own.

- **The days:** a bar a day of its uses, or of its total when the limit counts the amount (good at or under the limit, bad over it, today in info, empty before the habit was added), the plan's limit as steps and the 7-day average as a line, then the range in words.
- **The trend:** a least-squares line through the 7-day averages (7 at least): "Falling about 0.2 a day; at this rate it reaches the goal of 0 around Fri, Mar 20", or "Not yet falling".
- **The hours:** uses and urges waited out per hour of the owner's day, in the owner's time zone, and the busiest hours in words.
- **Compare habits:** off by default and never saved: every habit's 7-day average on one scale, each named.

**The grown console** (ADR-0069, #1303) shows the habits on the left and the picked habit's graphs open on the right (`ui/board.tsx`, #469), the first habit picked to start; a row's click picks its habit as well as opening its card, and the picked row carries the selection's edge. In the console's pane, **Graphs** at the top of the body (or the frame's Expand) grows the console round it, and Shrink brings the pane back, in the same window, with an open card or check-in as it was; a kept body has no console round it to grow, so it has no **Graphs** at the top. In the pane each habit's own **Graphs** stays; grown, neither shows, since the graphs are open. The graphs have one 30 or 90 day switch: the picked habit's panel with its name and 7-day average, its trend and range in words, its day chart and its hour pattern ("No entries yet." for a habit with none), then every habit's 7-day average compared. The charts are the same pieces as the Graphs view, with a wider drawing box.

**The daily line** (`server/daily.ts`) is also the portal's line on the rail and its Glance tile (the free line, #1272): what the day's log holds ("Logged: 1 had, 1 waited out."), and on a day with nothing logged yet where the first habit stands, in its row's words ("Habit A: 0 today · 1 under."). "Nothing logged yet." is only for a portal with no habit; an ended day with nothing logged is "Nothing logged."

## The step-down plan

Each habit has a plan, worked out from the plan and the history alone (`server/plan.ts`):

- **A start:** either a daily limit, or "measure first": a 7-day baseline week of tracking only, after which the plan starts at that week's daily average, rounded up.
- **Steps:** every `stepEveryDays` days (7 by default) the limit drops by `stepBy` (1), down to the `goal` (0, quitting).
- **Holds:** a step is held, keeping the limit, when the limit was passed on more than 2 days of the period that just ended.
- Changing a plan restarts it from today. The history stays.

### Track only

A habit can be tracked only, for knowing rather than cutting down (`plan.mode`: `step-down` by default, or `track`; #1357): each day's count and total, the history and the averages, with no limit, verdict, pacing or step-down. Its phase is `tracking`; its limit is null every day (in the history, the graphs and `quit-that.logged`, whose `overLimit` stays false); its streak is 0; the graphs' trend still says whether the average falls, with no goal. The other plan fields are kept unused, so switching back to `step-down` restores them; a switch either way restarts the plan from today, as a plan change does. Add one with `plan: { mode: "track" }`; a limit comes later by asking Silas for a plan (`mode: "step-down"` with a start limit, or a measured week). Every habit from before keeps its step-down plan.

## The verdict

`server/pattern.ts`, one of:

| Verdict          | When                                                                               |
| ---------------- | ---------------------------------------------------------------------------------- |
| **Measuring**    | During the baseline week.                                                          |
| **Excessive**    | One more now would go over today's limit (or it's already over).                   |
| **Cutting down** | Under the limit, and the daily average over the last 7 days is below the 7 before. |
| **Moderation**   | Under the limit, but the average isn't dropping.                                   |

Averages skip days before the habit was added, and need 3 days of history.

A habit tracked only has no verdict (`verdict` is null in the status and the log's result): its reason says what it counts ("Tracking only: 3 today; 2.4 a day this week."), and the check-in, Telegram's check-in and logged reply and the fresh take's prompt show that reason instead of a verdict line.

## Pacing

`server/pacing.ts`, with no AI: how to spread today's uses left across the waking time left. `status.pacing` is null while measuring or tracking only.

- **The waking day:** each habit's `wakeStart` and `wakeEnd`, in minutes after midnight in the owner's day (07:00 to 23:00 by default). The widget's settings call them "Day starts" and "Day ends". Changing them keeps the plan and its start.
- **The target gap** is the waking time left divided by the uses left under today's limit; while the daily average is falling, never below the usual gap.
- **The line**, the same in Telegram and the widget, says one of three things:
  - ⏳ **ahead of pace:** wait this long to be on pace;
  - 🎯 **on pace:** one now keeps today on the pace; a wait that would run past the end of the day is not given: the rest of today fits instead;
  - 📈 **past the limit:** one more goes over today's limit, by how many, and above the 7-day average when it does.

## Products

Optional, per habit, with no AI (`server/products.ts`, `server/units.ts`, `server/amount.ts`, #1356). A new substance is data, never code.

- **A unit** (`amountUnit`, a free label such as "mg" or "units"): every dose is in it.
- **Products:** what the habit is had as, up to 40 a habit, in the owner's order (the first is the default). Each has a name and up to 5 aliases, a **size unit** (a mass such as `g`, a volume such as `ml`, or a count such as `piece`) and up to 8 **sizes** the owner OK'd, the first the default, each with an optional name ("session"). Its dose is given one of two ways:
  - **directly:** the dose of its default size (Product A, 500 ml at 160 mg is 0.32 mg per ml, so 750 ml is 240 mg);
  - **from its potency:** the share of a size that is the dose, for a product sized in a mass unit when the habit's unit is a mass too (a 0.1 g session at 78 % is 78 mg). Mass units (mcg, mg, g, kg) are the only conversion; a potency on anything else is refused (`potency_needs_mass`).
  - A size may have its own dose, which overrides the product's dose per unit × the size.
- A habit's `byPotency` says its products' doses come from potency. Each product keeps who its figure came from (`basis`: the owner, or a source looked up) and an optional effects note (at most 500 characters) with who wrote it; `quit-that.products` gives only the owner's own effects, never a source's text, title or link.
- **Names and aliases** are unique across every tracked habit and product, ignoring case; a product is named by its name, an alias or its id, as a habit is.
- **Logging:** a use may carry an amount, and a product by name (`method`), which logs its default size's dose and links the entry to the product and size. An entry keeps the dose and the product's name it was logged with: a product changed later rewrites no history, unless the owner says the new figure corrects a mistake (`fixPast`), which refigures the product's entries logged at a size.
- **Presets** are the first 5 products at their default size (`Habit.presets`), for the check-in's buttons. `presets?` on `addHabit` and `updateHabit` still works for the old editor: a new name adds a product of one piece a size, a known one takes the new dose, and none is removed. The products migration made every preset a product, in order, and linked the uses logged with it.
- **What the limit counts** (`limitBy`): `uses` by default, or `amount`. With `amount`, the plan, the averages, the verdict, the pacing, the streak, the row's bars and the graphs read each day's total. A use counts its amount, or the default product's default dose when it has none (1 with no products), and "one more" is that dose.
- Changing what the limit counts restarts the plan; the unit, the products and `byPotency` don't. Entries from before amounts keep none.

## Easing

`server/easing.ts`, with no AI: whether the habit's pull is easing, in `status.easing`. Every figure is the owner's own data or an approved finding's own text; there is never a percentage.

- **The weeks:** this week is the 7 × 24 hours before now, last week the 7 × 24 hours before that. Each week's usual gap is the median of the gaps between its uses (2 gaps at least). The longest gap this week counts the one still open since the last use, up to a week. The averages are the verdict's (`avg7`, `prevAvg7`).
- **The state:** "too early" under 10 days of history ("Too early to tell: day 4 of 10."). Then the average falling and the usual gap growing are each better, the opposite each worse: **easing** when one or both are better and none worse, **not easing yet** when one or both are worse and none better, **holding** otherwise.
- **Recovery:** with an approved `recovery` finding, the full summary quotes its claim, strength and source, its range as it states it, and whether the time since the last use is before, inside or past it (the windows count from the last use, as the evidence library's do). Proposed, rejected and `benefit` findings never show here.
- **Where:** one line in every check-in, in Telegram and the widget, switched per habit with "Show easing in check-ins" in the settings (`easingLine`, on by default; switching it keeps the plan). The full summary comes from `/quit easing <name>` or "how is <name> going" in Telegram.

## Telegram (ADR-0014)

Core answers these without the assistant, so they cost no AI unless a fresh take is on or asked for.

- **A habit's name or alias, sent alone:** the check-in. Case, spacing and end punctuation don't matter. Anything longer still goes to the assistant.
- **`/quit`:** every habit with today's count, as buttons. **`/quit <name>`:** that habit's check-in.
- **`/quit easing <name>`**, or **"how is <name> going"** sent alone (a name or an alias; case, spacing and end punctuation don't matter): that habit's full easing summary. **`/quit easing`:** every habit's easing line, with a button each. "how is it going" is not claimed: it goes to the assistant.
- **The check-in's buttons:** ✅ Having one, ⏳ I'll wait, ✨ Fresh take, and ↩ Undo after a log. A habit with presets gets a second row, one button per preset (`/quit had <habit id> <check-in id> <preset index>`). They carry ids and indexes only (`/quit had <habit id> <check-in id>`, `/quit undo <entry id>`), never names.

## A button check-in

A press of a Hue switch's button can bring a habit's check-in to Telegram (#512), the same one `/quit <name>` sends, with ✅ Having one, ⏳ I'll wait and the presets. Its decision logs once per check-in, through the same code as `/quit`'s buttons; there is no ✨ Fresh take (an alert's answer drops its buttons, and an automation asks no AI), and no ↩ Undo button (undo in the widget).

1. On the Automations page, open **A button starts a check-in** (it ships off), pick the **Switch** (every Hue sensor is listed: pick the switch), its **Button** (1 to 4; 1 is the top one) and the **Habit**, then switch it on. With no switch or habit picked it can't be switched on, so nothing runs.
2. Under Portal masters, set **Quit That**'s `quit-that.startCheckIn` to **Auto**. It ships Ask, and an Ask step waits for your OK, so without Auto a press does nothing you see.

The check-in arrives within about 10 seconds (the lights portal reads the buttons every 10 seconds). One is open per habit: a new press replaces a check-in left unanswered (whose buttons still log once), and a second press within a minute sends nothing more (the automation waits a minute between runs, and the alert keeps 30 seconds between two check-ins). The alert `quit-that.checkInPrompt` is the owner's to switch off like any alert.

## Research

Each habit can have a library of researched findings (#444), so a check-in can say what is known for the time since the last one, with its source. There is no AI in it: the research runs outside the app, once per habit, in a Claude session with web search, and nothing is used until the owner approves it.

- **The research file** is a JSON object, `{ "items": [ … ] }`, each item exactly `{ "claim", "fromMinutes", "toMinutes", "kind", "topic", "strength", "source": { "title", "year", "url" } }`:
  - `claim`: one plain sentence, at most 300 characters, with no advice;
  - `fromMinutes` to `toMinutes`: when it holds, in minutes after the last use (from inclusive, to exclusive, at most a year);
  - `kind`: `mental` or `physical`; `topic`: `benefit`, or `recovery` for how long cravings or the body's response take to ease;
  - `strength`: `strong`, `moderate` or `weak`;
  - `source`: the title (at most 200 characters), the year (1900 to 2100) and an `https` link with no user name. An item without a source is left out of the file.
- **Import** it from the habit's settings, under "Research": "Import a research file (.json)" reads the file in the widget (512 KB at most, `{ "items": [ … ] }` or a bare list) and sends only its items to `quit-that.importEvidence { habit, items }`, then says how many were added, skipped and refused. New items are stored as proposals; one the habit already has (the same claim and link) is skipped, whatever its status, so a re-run never changes a reviewed item. An item that doesn't fit is refused with its place in the list and why ("no source link", "not https", "window ends before it starts").
- **Review** each proposal in the widget's settings, under "Research": Approve or Reject (`quit-that.reviewEvidence`). A decision can be changed later.
- **The check-in** shows one approved `benefit` item instead of the benefits list: one that holds now (the strongest, then the narrowest window), else the next to start (the soonest, then the strongest), with its strength, source and link. With none, it shows the inspiring line (below) or the benefits; a fresh AI take, when asked for, replaces either. `recovery` items are kept for later.

The findings and links live in core's database only (ADR-0013); logs carry habit ids and counts, never a claim or a link.

## The inspiring line

`server/inspiration.ts`, with no AI (#446): when no approved finding fits, the check-in's "If you wait" is one line from the owner's own numbers, in `status.inspiration`, instead of the benefits.

- **The templates**, in order, each shown only when its fact holds: past the usual gap ("You've already waited 2h 30m, longer than your usual gap of 1h 30m."), the longest gap this week (an hour or more), urges waited out this week, the daily average down from the week before, the streak of days at or under the limit, and the time still to go to the usual gap. A missing number is never true, so a habit with no history gets its saved benefits.
- **No repeats:** the first true template not among the habit's last 5 lines wins; with none, the benefits show. A check-in that shows a line remembers it (`recent_lines`); one that shows research or a fresh take, and every status read, remembers nothing. A failed write is logged and the check-in goes on.
- **A fresh take**, when on or asked for, gets the same numbers and is asked to build its take from them, never a general quote.

## AI

Always through `ctx.ai`, so capped and counted as `core:quit-that`. The prompts are generic; Claude gets the habit's name and the numbers, never the owner's profile.

| Action                    | When                                                                                  | Model, limits                                | Cost                   |
| ------------------------- | ------------------------------------------------------------------------------------- | -------------------------------------------- | ---------------------- |
| `quit-that.draftBenefits` | Once, when a habit is added in the widget, and on "Re-draft with AI"                  | Sonnet 5.5, effort low, 1,500 tokens at most | Under 1¢ (about 0.7¢)  |
| `quit-that.freshTake`     | On the ✨ button, or on every check-in while the habit's "Fresh AI take" switch is on | Haiku 5.5, effort low, 500 tokens at most    | A small fraction of 1¢ |

A fresh take that's refused (a cap reached), fails or takes over 10 seconds falls back to the saved benefits, with a note saying why.

## Actions and events

| Name                                                                | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `quit-that.habits {}`                                               | Every habit with today's status, without the benefits, and its `undoable` entries: those logged in the last 30 minutes, newest first, by id. A Claude tool.                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `quit-that.checkIn { habit }`                                       | The check-in, with a `checkInId`. Logs nothing. A Claude tool.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `quit-that.log { habit, kind?, at?, checkInId? }`                   | Logs "had" (the default) or "waited", now or up to 7 days back; once per `checkInId`. A use may carry an `amount?` or a product by name (`method?`), which gives its default size's dose. Changes data. A Claude tool.                                                                                                                                                                                                                                                                                                                                                                                                 |
| `quit-that.history { habit?, from?, to? }`                          | Each day's uses, waits, limit and total (the amount when the limit counts it): 14 days by default, 366 at most. A Claude tool.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `quit-that.series { habit, days }`                                  | One habit's last 30 or 90 days for the Graphs view: each day's uses, waits, limit, total and its 7-day average (empty before the habit was added), the trend to the goal, and uses and waits per hour of the owner's day. Not a tool.                                                                                                                                                                                                                                                                                                                                                                                  |
| `quit-that.addHabit { name, aliases?, plan? }`                      | Starts tracking a habit (default plan: measure first, then −1 every 7 days to 0; waking day 07:00 to 23:00, or `wakeStart?` and `wakeEnd?`; amounts: `amountUnit?`, `presets?`, `limitBy?`, `byPotency?`). Changes data. A Claude tool.                                                                                                                                                                                                                                                                                                                                                                                |
| `quit-that.updateHabit { habit, name?, aliases?, plan?, freshAi? }` | Renames, re-plans (restarting the plan), switches the fresh take or easing line (`easingLine?`), sets the waking day (`wakeStart?`, `wakeEnd?`) or the amounts (`amountUnit?`, `presets?`, `byPotency?`, `limitBy?`, which restarts the plan). Changes data. A Claude tool.                                                                                                                                                                                                                                                                                                                                            |
| `quit-that.archiveHabit { habit }`                                  | Stops tracking; the history stays. Not a tool.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `quit-that.products { habit }`                                      | The habit's products in order, each with its sizes and each size's dose in the habit's unit, its potency, the owner's own effects, `uses30` (uses in the last 30 days) and `lastAt`; never a source's title or link, nor effects text from one. A Claude tool.                                                                                                                                                                                                                                                                                                                                                         |
| `quit-that.addProduct { habit, name, sizeUnit, … }`                 | Adds a product with the owner's own figures: `aliases?`, `sizes?` (one of 1 when left out), and `dose?` for the default size or `potencyPercent?`; `effects?`. Changes data. A Claude tool.                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `quit-that.updateProduct { product, … }`                            | Renames a product or changes its aliases, sizes, dose or potency, effects or place (`sort`, 0 is the default). A new figure leaves earlier entries as logged; with `fixPast: true` it refigures those logged at a size. Changes data. A Claude tool.                                                                                                                                                                                                                                                                                                                                                                   |
| `quit-that.archiveProduct { product }`                              | Stops offering a product; its entries keep their dose and name. `risk: 'delete'`. Not a tool.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `quit-that.setBenefits { habit, benefits }`                         | Replaces the benefits (the widget's editor). Not a tool.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `quit-that.draftBenefits { habit }`                                 | Has Claude draft the benefits. Not a tool.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `quit-that.importEvidence { habit, items }`                         | Stores a research file's items as proposals; the same claim and link are skipped, an item without an https source is refused. Changes data. Not a tool.                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `quit-that.reviewEvidence { id, status }`                           | Approves or rejects a researched item; only approved ones are used. Changes data. Not a tool.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `quit-that.evidence { habit, status? }`                             | A habit's researched items, newest first, for the review in the widget. Not a tool.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `quit-that.freshTake { habit }`                                     | A fresh AI take, or a note. Not a tool.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `quit-that.undo { entryId }`                                        | Removes an entry logged in the last 30 minutes; later it answers that it's too late. Changes data; `risk: 'delete'`, so it ships Ask and is never offered as Auto. A Claude tool (#1166): the id comes from the `quit-that.log` result or `quit-that.habits`' `undoable`.                                                                                                                                                                                                                                                                                                                                              |
| `quit-that.dashboard {}`                                            | Everything the widget shows: 14 days of counts and `streakDays` per habit. Not a tool.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `quit-that.startCheckIn { habit }`                                  | Sends the habit's (by id) check-in to Telegram as the `quit-that.checkInPrompt` alert. Changes data; ships Ask. Not a tool.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `quit-that.habitChoices {}`                                         | The active habits as `{ choices: [{ id, label }] }`, for the automation's habit. Not a tool.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `quit-that.updated`                                                 | Sent on every change, with the habit's id and no names.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `quit-that.logged`                                                  | Named event (ADR-0026), not retained: a decision was logged (not again for a repeated check-in). `{ habitId, entryId, kind, day, at, count, limit, overLimit }`: the habit's id (never its name), the entry's id, `had` or `waited`, the owner's day it counts for, when it happened, the day's total after it (uses, or the amount), the day's limit (null with none) and whether this entry took the day past its limit (true on that one use only, never on an urge waited out, #1067). An automation on it with the condition `{ payload: "overLimit", op: "eq", value: true }` runs once on the day it goes over. |

A habit is named by its name, an alias or its id. When no name or alias matches exactly, a singular or plural form does (a trailing "s" or "es" added or dropped, so "zorble" finds "Zorbles"), but only when one habit alone has it (#1164); a habit's name sent alone to the bot still has to match exactly. A product is named the same way. Names and aliases are unique across the tracked habits and their products, ignoring case, and a message naming either gets this portal's tools (the `terms` hook). There are at most 20 habits, 5 aliases each and 30 benefits each.

## Data

In core's database only (ADR-0013); no exports.

- `quit_that_habits`: the name, aliases, plan, benefits, the fresh-take and easing-line switches, the waking day, the amounts (unit, what the limit counts, `by_potency`), the old presets (read once by the products migration, never written since), the last 5 inspiring lines shown, and when it was added or archived.
- `quit_that_products`: each habit's products: the name and aliases, the size unit, the dose per size unit (`concentration`), the potency, the sizes (`{ size, name, dose }`, the default first), the effects and who wrote them, the figure's basis and its source (title, https link, year) when sourced, the owner's order, and when it was added, changed or archived.
- `quit_that_entries`: one row per decision, with `kind` (`had` or `waited`), the time in UTC, the owner's day, the check-in it answers (unique per habit), the amount and the product's name as logged, the product and its size, and when it was logged.
- `quit_that_evidence`: the researched findings, each with its window, kind, topic, strength, source and status (`proposed`, `approved` or `rejected`), and when it was imported and reviewed.

Logs carry habit ids, counts and AI costs, never names or message text.
