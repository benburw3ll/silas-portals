# Gratitude

A daily gratitude journal, ported from v0.1's gratitude widget:

- three entries a day, each with a prompt the assistant writes for that day;
- a tracker of lists, things, full days and the streak;
- a random day from the past, and the countdown to the next day;
- "Reflect on my journey": the assistant reflects on the journal. It runs once a day after the third entry, or when asked.

## The widget

The look is `docs/design/v1-screens.md`, section 2 (#363). It reads the same all day:

- **Header:** the title is always "Gratitude"; the status line is the weekday and the day's count ("Wednesday · 1 of 3 today"); a chip on the right holds the streak ("23 days", good when above zero).
- **Body:** three prompt blocks, each with a thin rule on its left (good once answered, info while open), the prompt in one line and, under it, the saved entry as text (a click rewrites it, which saves a correction) or a box with a ✓ to answer it. The blocks stay the same once the day is done.
- **Reflect:** "Reflect on my journey", the view's one primary button, with "Reflecting…" and "Your reflection is ready"; the reflection opens under it.
- **More:** a folded line at the bottom with the tracker's counts (lists, things, full days), "A day from the past" and the countdown to the next day.
- **One-line words** (`compact`, #295; nothing draws them since ADR-0039, when the rail's `line` glance took that place): today's entries ("1 of 3") and the streak ("23-day streak", or "Start today's three"); "--" and "No data yet" before the first entry.

It uses the Glass family. The entries are deeply personal: they reach the widget, the assistant and, bounded, the reflection, never the logs.

## Goal and nudge

- **Want `entryBy`:** "Write an entry by", a time of day; no goal by default. `met` is true for a day once that day has at least one entry in `gratitude_entries`, for the day asked about, never today's state.
- **Nudge `gratitude.entry`** (ADR-0033): at that time, if the day has no entry, a room's lights lock in one colour; 45 minutes later a message names the gratitude entry. It ends when `gratitude.added` arrives and `met` is true for the nudge's day, on Not today, when the owner switches it off, or when its day ends (`window: 'untilDayEnd'`). It ships off, and so does its lock.
- **Switching it on:** set "Write an entry by" under Portal masters on the hub's Silas page, then in the Nudges card switch the nudge on, its lock on, and choose the room. The lock runs only once the lights portal's lock action is Auto under Portal masters.

## Data and exports

- `gratitude.add` saves entries into the database, which is the only copy (ADR-0013). Only if the owner set export folders are the CSV and that year's markdown also written there, in v0.1's formats (`<folder>\Gratitude\…`), after each entry and nightly at 03:50.
- `gratitude.prompts` writes each day's prompts at 00:05, or when the PC wakes.
- `gratitude.reflect` makes the reflection and keeps it in the database. If an export folder is set, it's also appended to `reflections\reflection-<day>.md` there.

## Actions, events and jobs

| Name                                  | What                                                                                                                                                                                                                                               |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gratitude.entries { from?, to? }`    | v0.1's `gratitude_entries`: the latest text for each day and slot (by default the last 14 days), plus the latest reflection. A Claude tool.                                                                                                        |
| `gratitude.add { text, number? }`     | v0.1's `gratitude_add`: today's next free slot, or slot `number`, which saves a correction. It refuses a full day and an empty entry. A Claude tool.                                                                                               |
| `gratitude.today {}`                  | Everything the widget shows: the slots, prompts, tracker, latest reflection and when the next day starts. Not a tool.                                                                                                                              |
| `gratitude.pastDay {}`                | A random earlier day. Not a tool.                                                                                                                                                                                                                  |
| `gratitude.reflect {}`                | The reflection: a Claude call, so not a tool. Changes data.                                                                                                                                                                                        |
| `gratitude.updated`                   | Sent when entries, prompts or the reflection change. Carries a time only.                                                                                                                                                                          |
| `gratitude.added`                     | Named event (ADR-0026), not retained: an entry was saved. `{ day, slot, replaced, filled, at }`: the day, its slot (1–3), whether it replaced the slot's entry, how many of today's slots are filled (1–3, so 3 is a full list) and when. No text. |
| `gratitude.export` (03:50)            | The CSV and every year's markdown, to the export folders, if any.                                                                                                                                                                                  |
| `gratitude.prompts` (00:05, catch-up) | Today's prompts, if they aren't written yet.                                                                                                                                                                                                       |

## AI

- **Model:** Sonnet 5.5 at effort `low`, as v0.1 has it, with structured outputs. `maxTokens` is 1,000 for the prompts and 3,000 for the reflection, so the reservations stay well under the $0.50-a-day plugin cap. Both are charged to `core:gratitude`.
- **Neutral prompts:** v0.1's prompts had the owner's background written in. Here the prompts are neutral and send the profile's "about me" text (`aboutOwner: true`), so what the journal AI knows about the owner lives in Settings, not in code.
- **A bounded reflection.** v0.1 sends every entry ever written, so its cost grows each day. Here the reflection gets:
  - counts over the whole journal (days, entries, full days, streak, first day);
  - the previous reflection, as the long view (at most 3,000 characters);
  - the newest entries, up to 150 entries or 12,000 characters.

  So the prompt stays around 5k tokens however long the journal gets.

- **Prompt tidying:** Claude's prompts are tidied the way v0.1's `gratitude-ai.ps1` does it: no trailing `?.!`, one `…` at the end, at most 50 characters. The recent prompts it must avoid are the last 30 days' prompts.

## Data

| Table                   | What                                                                                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `gratitude_entries`     | Every entry, in order, as v0.1's append-only CSV kept them: day, slot, text, correction, `saved_at` in UTC and as written (rows from v0.1 keep its formats). |
| `gratitude_prompts`     | Each day's three prompts.                                                                                                                                    |
| `gratitude_reflections` | Reflections, with the count and model.                                                                                                                       |

## Differences from v0.1

- **The reflection** appears inside the widget instead of in a second window, and there is no "Open folder" link: widget windows can't open other windows or Explorer.
- **No backup mirror:** v0.1's `data\gratitude-backup` copy is gone. Core's nightly database backups replace it.
- **The cache file:** the latest reflection lives in the database, not in `data\reflection-cache.json`.
