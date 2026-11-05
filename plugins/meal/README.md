# Meal

The coach's meal plan as a checklist for the meal day in progress: meals with their foods and amounts, supplement and medication pins on their own schedules, the training split as chips, the week as a grid, End day, and the streak of perfect days. Claude can read a new plan from the coach's PDF, change the plan from a plain-language request, and answer questions about adherence. It ports v0.1's meal widget (`widgets/meal`) and its hub tools, in shadow mode until its cutover (ADR-0012).

## Data

All in core's database (ADR-0013):

- **`meal_plan_versions`:** every plan the owner has had, newest last (v0.1's `meal-plan.json` and its `.bak` copies). The plan's items and pins carry short ids, so a tick follows its item when it moves to another meal or survives an AI edit; v0.1 matched ticks by their text.
- **`meal_state`:** the week in progress (its Monday), the meal day in progress (`cur`, which only moves on End day), the split chips, what was trained today, and v0.1's window place.
- **`meal_checks`:** the week's ticks by day and item id, with the local time of each, unticked cells included, as v0.1 keeps them. A v0.1 tick whose item the plan no longer has keeps its text (`legacy:<Group>|<Item>`).
- **`meal_history`:** one record per ended day, v0.1's `meal-history.jsonl` lines.
- **`meal_perfect`:** the perfect days the streak counts.

## Actions

| Action            | Tool | What                                                                                                   |
| ----------------- | ---- | ------------------------------------------------------------------------------------------------------ |
| `meal.today`      | yes  | v0.1's `meal_today`: the meal day in progress by group (pins due included), each item done or not.     |
| `meal.plan`       | yes  | v0.1's `meal_plan`: the plan in v0.1's shape.                                                          |
| `meal.check`      | yes  | v0.1's `meal_check`: ticks the first item due today whose text contains the words.                     |
| `meal.edit_plan`  | yes  | v0.1's `meal_edit_plan`: Claude changes the plan from a request, one edit at a time.                   |
| `meal.end_day`    | yes  | v0.1's `meal_end_day`: logs the day (perfect or not), moves on, and rolls the week over after Sunday.  |
| `meal.ask`        | yes  | v0.1's `meal_ask`: Claude answers over the plan, the last 120 ended days and the week in progress.     |
| `meal.dashboard`  | no   | What the widget shows.                                                                                 |
| `meal.toggle`     | no   | Ticks or unticks one cell of the week.                                                                 |
| `meal.split`      | no   | Switches a split chip, or clears them ("reset"). When every chip is on, they start over, as in v0.1.   |
| `meal.move`       | no   | Moves a food to another meal (drag and drop); its ticks go with it.                                    |
| `meal.import_pdf` | no   | Claude reads a new plan from the coach's PDF; the split and the week's ticks start afresh, as in v0.1. |

Every action that changes something is refused in shadow mode, and so are the AI calls.

## AI

All three calls are Sonnet 5.5, charged to `core:meal` under the shared caps and the per-plugin cap. They set `aboutOwner: true`, so the profile's "About me" goes with them.

- **The prompts are neutral.** v0.1's had personal details written into them (who the plan is for, which foods to keep), which hard rule 2 forbids in code. The owner's food rules now come from "About me". So before the cutover, add them there, for example which carbs you eat when a plan offers a choice.
- **Plan edits** (effort low, at most 8,000 tokens out): Claude sees the plan with its ids and keeps each kept or moved item's id. Ids it invents are replaced, and ticks for items it removed go (v0.1's Remap-Checks).
- **The PDF** (effort medium, at most 8,000 tokens out) goes to Claude as a PDF, which it reads whole, text and pages, at up to 10 MB. v0.1 rendered up to 8 pages to images with Windows' PDF reader. Telegram can't send one, as in v0.1.
- **Questions** (effort low, at most 2,000 tokens out) send what v0.1 sends: the plan, up to 120 history lines, the week's state and the question.

## Events, jobs and commands

- **`meal.updated`:** sent after every change, and after each shadow import that found something new.
- **`meal.import`** (shadow mode, every 5 minutes, and before each read): it re-reads v0.1's three files when they change, giving items ids (an item keeps its id while its text stays). It then checks parity: the files the tables would write against v0.1's, compared as data, not bytes, because v0.1 reads them with `ConvertFrom-Json`. The widget's footer shows "Matches v0.1", or which file differs.
- **`meal.export`** (write mode, nightly and after each change): the three files in v0.1's shapes, in the owner's export folders if they set any. `cli plugins export meal <folder>` writes them once, for a rollback; copy them into v0.1's `data\`.
- **Commands, as v0.1's:** `/meal` (and `/meals`), `/check <item>`, `/endday`, and `/plan <change>` (and `/mealedit`).

## Differences from v0.1

- **Writes go to core directly.** v0.1's hub dropped command files in `data\meal-cmds` for the running widget to carry out; that mailbox goes, and the tools work whether or not the widget is open.
- **Ticks follow ids, not texts.** After an edit or a move, a tick stays with its item even if two meals hold the same food.
- **The PDF is read as a PDF,** not as page images.
- **Ask opens inside the widget,** and so does nothing else: widget windows can't open windows.
- **Importing a PDF clears the week's tick times** along with the ticks. v0.1 left the times behind.
- **The window's place** came from v0.1's tracker (`left`, `top`), not `layout.json`; `cli layout import-legacy meal` reads it from there.
