# Gratitude

A daily gratitude journal, ported from v0.1's gratitude widget (`widgets/gratitude`):

- three entries a day, each with a prompt Claude writes for that day;
- a tracker of lists, things, full days and the streak;
- a random day from the past, and the countdown to the next day;
- "Reflect on my journey": Claude reflects on the journal. It runs once a day after the third entry, or when asked.

It uses the Glass family. The entries are deeply personal: they reach the widget, the assistant and, bounded, the reflection, never the logs.

## Modes (ADR-0012)

The manifest `replaces` v0.1's `gratitude` widget and its hub actions `gratitude_entries` and `gratitude_add`, so the plugin starts in **shadow** mode.

- **Shadow:** v0.1 still owns `Documents\Gratitude`, `data\gratitude-prompts.json` and `data\reflection-cache.json`.
  - The `gratitude.import` job reads them every 5 minutes, as do the reading actions before they answer. The Documents files come from `ctx.legacyDocuments` (v0.1's Documents folder), and the data files from `ctx.legacyRoot`.
  - It mirrors the CSV's rows into `gratitude_entries`, and adds v0.1's prompts and its latest reflection.
  - It then checks **parity**: the CSV and each year's markdown rendered from the table, compared with v0.1's bytes. The widget's footer shows "matches v0.1", or the days that differ.
  - Nothing is saved, nothing is exported, and **no Claude call is made**: v0.1 writes the prompts and the reflection.
- **Write,** after `cli plugins mode gratitude write` and a shell restart:
  - `gratitude.add` saves entries into the database, which is the only copy (ADR-0013). Only if the owner set export folders are the CSV and that year's markdown also written there, in v0.1's formats (`<folder>\Gratitude\…`), after each entry and nightly at 03:50.
  - `gratitude.prompts` writes each day's prompts at 00:05, or when the PC wakes.
  - `gratitude.reflect` makes the reflection and keeps it in the database. If an export folder is set, it's also appended to `reflections\reflection-<day>.md` there.
  - Core stops bridging `legacy.gratitude_entries` and `legacy.gratitude_add`, and the assistant answers the gratitude area from here.
  - **A rollback:** `cli plugins export gratitude <Documents>` writes v0.1's CSV and markdown from the database, then `cli plugins mode gratitude shadow`, a shell restart, and starting v0.1's widget again.

## Actions, event and jobs

| Name                                  | What                                                                                                                                                                                               |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gratitude.entries { from?, to? }`    | v0.1's `gratitude_entries`: the latest text for each day and slot (by default the last 14 days), plus the latest reflection. A Claude tool.                                                        |
| `gratitude.add { text, number? }`     | v0.1's `gratitude_add`: today's next free slot, or slot `number`, which saves a correction. It refuses a full day and an empty entry. Changes data, so it works in write mode only. A Claude tool. |
| `gratitude.today {}`                  | Everything the widget shows: the slots, prompts, tracker, latest reflection, when the next day starts, the mode and the parity. Not a tool.                                                        |
| `gratitude.pastDay {}`                | A random earlier day. Not a tool.                                                                                                                                                                  |
| `gratitude.reflect {}`                | The reflection: a Claude call, so not a tool. Changes data.                                                                                                                                        |
| `gratitude.updated`                   | Sent when entries, prompts or the reflection change. Carries a time only.                                                                                                                          |
| `gratitude.import` (every 5 min)      | Shadow only: the re-import and the parity check.                                                                                                                                                   |
| `gratitude.export` (03:50)            | Write only: the CSV and every year's markdown.                                                                                                                                                     |
| `gratitude.prompts` (00:05, catch-up) | Write only: today's prompts, if they aren't written yet.                                                                                                                                           |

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

| Table                   | What                                                                                                                                                            |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gratitude_entries`     | Every row of v0.1's append-only CSV, in order: day, slot, text, correction, `saved_at` in UTC and as v0.1 wrote it (the widget's and the hub's formats differ). |
| `gratitude_prompts`     | Each day's three prompts.                                                                                                                                       |
| `gratitude_reflections` | Reflections: v0.1's latest (imported from its cache) and this plugin's own, with the count and model.                                                           |

## Differences from v0.1

- **The reflection** appears inside the widget instead of in a second window, and there is no "Open folder" link: widget windows can't open other windows or Explorer.
- **No backup mirror:** v0.1's `data\gratitude-backup` copy is gone. Core's nightly database backups replace it.
- **The cache file:** the latest reflection lives in the database, not in `data\reflection-cache.json`, which isn't written after the cutover.
- **Older reflection files:** v0.1's earlier reflection files stay where they are. Only the latest reflection is imported.
