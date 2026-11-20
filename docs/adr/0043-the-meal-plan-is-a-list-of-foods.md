# 0043. The meal plan is a list of foods, with optional folders

- Status: Accepted (2026-11-20, with the owner's OK)
- Date: 2026-11-20
- Deciders: the owner (the plan as a list of foods ticked one by one, with meals as folders they may make, use or ignore); drafted by Claude from the O24 plan
- Narrows: the Meals body in `docs/design/v1-screens.md` (a check row per meal, "N of M meals")

## Context

The meal portal stores the plan as meals with foods in them: `Plan { split, groups: { name, items: { id, text }[] }[], pins }` in `meal_plan_versions.plan`, the only copy ([0013](0013-database-is-the-only-copy.md)). A food can exist only inside a meal, the widget's rows and counts are per meal, the glance's "next" is the next meal with something left, and a food outside any meal has nowhere to go. The owner usually doesn't follow meals: they want one list of foods they tick one by one, and meal folders they can make when they want them and ignore when they don't, which Silas still recognises.

What must not change: ticks are keyed by the food's id (`meal_checks.item`, since the port from v0.1, which keyed them by text and lost them on an edit); history records carry each food's group name as `group`; the exports keep v0.1's three shapes (`meal-plan.json` with groups, `meal-tracker.json` with `Day|Group|Item` keys, `meal-history.jsonl`); the perfect-day rule and the streak are already per food and due pin.

## Decision

1. **Foods are the plan.** The meal plan is one ordered list of foods, each a short text with its amount in brackets ("rice (200 g)") and a stable id that its ticks and history follow. A day's checklist, its counts ("N of M"), its perfect day and its streak are per food and per due pin, never per meal.
2. **A meal is an optional folder.** A folder is a name a food may carry (`folder`); the plan keeps the folders' order (`folders`), empty ones too, and a folder has no id, because nothing persisted points at one. A food outside any folder is on the day's list itself. The owner makes, renames and removes folders and moves foods in and out from the widget, through `meal.change_plan` (`add_folder`, `rename_folder`, `remove_folder`, `move_item` with or without a folder; `add_group`, `remove_group` and `group` stay as aliases) and in plain language; removing a folder keeps its foods on the list. Silas sees folders in `meal.plan` and `meal.today` and names a food by its text or "Folder: text", as `/check` does.
3. **Nothing re-ids.** The stored plan is upgraded in place once, when it is next read, and saved as a new version with `source: 'migrate'`: every group becomes a folder of the same name, every food keeps its id, and `meal_checks` and `meal_history` are not touched. The exports keep v0.1's shapes: one group per folder in order, then a group named `''` with the loose foods (left out when there are none), and tracker keys `Day||text` for them.
4. **"Optional" stays a word in the food's text** (v0.1's rule), not a field: every path (the perfect day, the daily line, the history, the AI prompts) already reads it.
5. **Supersedes nothing; narrows the Meals section of the v1 screens.** The body is a list of foods with folders drawn in place, a loose food as a row and a folder as a header with its foods under it, and "N of M" counts foods and due pins.

## Consequences

- A folder is display and naming only: it groups rows in the widget, the glance and `/meal`, prefixes a food's name for Silas and the history key, and nothing else depends on it. Renaming a folder rewrites `folder` on its foods and touches no tick.
- The history keys of old records continue unchanged: each old group is a folder of the same name, so `meal.history` still answers "Meal 1: rice (200 g)" for them, and a loose food by its text alone.
- The glance's "next" becomes the next unticked food, its folder before it ("Breakfast: oats"), with "N of M" over foods.
- Twins (one text twice) are refused within one folder and among the loose foods, the same scope rule as the old per-group one, so every food can still be named.
- On day one the owner sees the same checklist as before, sectioned by the old meals as folders, and ticks food by food; nothing to migrate by hand.
- No way back by reinstalling alone: once the `migrate` version is written, a build from before this ADR reads `plan.groups` of the newest version as undefined and the meal portal fails until that newest version is removed. No data is lost: the old version is kept beneath it, ids and ticks untouched.
- A stored version that is neither shape (no `foods` and no `groups`, or no `pins`) is refused as `bad_plan` when read, never read as an empty plan, so no later save can keep an empty plan and drop the week's ticks. Only a coach's PDF replaces it, as it replaces any plan, ticks and all; the bad version stays beneath.
- Revisit if something has to point at a folder (a schedule per meal, a kilocalorie total per meal): a folder would then need an id of its own.

## Alternatives considered

- **Folders with ids.** More fields and more ops for nothing that points at a folder: ticks follow foods, history carries names. Lost to decision 2.
- **A separate `optional` field.** Every path already reads the word in the text, and the AI prompts and v0.1's history speak it. Lost to decision 4.
- **Keeping groups and adding a loose group.** Two shapes for one thing ("a group that isn't a meal"), with every reader having to special-case it. Lost to decisions 1 and 3.
