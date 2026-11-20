# Meal

The coach's meal plan as a checklist for the meal day in progress: meals with their foods and amounts, supplement and medication pins on their own schedules, the training split as chips, a strip of the week, and the streak of perfect days. The meal day follows the calendar: it turns at 04:00, and the day before is logged then. Claude can read a new plan from the coach's PDF, change the plan from a plain-language request, and answer questions about adherence. It ports v0.1's meal widget and its hub tools.

## The widget

- **Header:** "Meals", the day in progress as its status line ("Wednesday", with "· everything checked" once the day is complete), and the streak of perfect days as a chip.
- **A check row per meal** due on the day: a circle, the meal's name and "2 of 3" (items done of due; optional items left out, unless the meal has nothing else). The circle ticks every item of the meal still open (on a finished meal it unticks them all); the name opens the meal's items, one meal at a time, each with its own tick and amount, and a food dragged onto another meal moves there. The pins are one more row at the end, "Supplements".
- **The day's bar** under the rows: "3 of 4 meals" and the share of items done of due (optional items left out, as the streak counts them).
- **In the desktop scene** (#388): the `dish` glyph and the glance view `next`, the first meal with items left and its "1 of 3", built by `nextMeal` in `glance.ts` from the rows the widget lists (`mealsOn`).
- **Status line (the `line` glance):** the meals done today ("3 of 4"), the day and the streak.
- **Folded at the bottom:** This week (the week strip, where a tap shows or fixes another day; the training split; the last four weeks from `meal.recent`), Ask or change the plan (the AI box), and More (End day, the coach's PDF, Clear this week).
- **On the portal's page** (the hub screen, #470): the same controls, nothing folded. The day's checklist on the left (the week strip that picks the day, the day's bar, then every meal open with its items; a meal's name still folds it away), and on the right, each under its heading, This week (the training split and the last four weeks), Ask or change the plan (the AI box, its reply under it) and More. Two columns from 900 px wide, one under it with the checklist first.
- **No kilocalories.** The v1 mockup shows kilocalories per meal and for the day; the plan has none (items are text with an amount in brackets), so the rows and the bar count items. If the plan carries them later, the row's right side and the bar take them.

## Data

All in core's database (ADR-0013):

- **`meal_plan_versions`:** every plan the owner has had, newest last (v0.1's `meal-plan.json` and its `.bak` copies). The plan's items and pins carry short ids, so a tick follows its item when it moves to another meal or survives an AI edit; v0.1 matched ticks by their text.
- **`meal_state`:** the week in progress (its Monday), the meal day in progress (`cur`: the calendar's, turning at 04:00, or the next day after End day), the split chips, what was trained today, and v0.1's window place (kept for the tracker export).
- **`meal_checks`:** the week's ticks by day and item id, with the local time of each, unticked cells included, as v0.1 keeps them. A v0.1 tick whose item the plan no longer has keeps its text (`legacy:<Group>|<Item>`).
- **`meal_history`:** one record per ended day, v0.1's `meal-history.jsonl` lines. A day the calendar ended carries `auto: true`; a day with nothing ticked isn't logged, so it reads as not tracked.
- **`meal_perfect`:** the perfect days the streak counts.

## Actions

| Action             | Tool | What                                                                                                      |
| ------------------ | ---- | --------------------------------------------------------------------------------------------------------- |
| `meal.today`       | yes  | v0.1's `meal_today`: the meal day in progress by group (pins due included), each item done or not.        |
| `meal.plan`        | yes  | v0.1's `meal_plan`: the plan in v0.1's shape.                                                             |
| `meal.check`       | yes  | v0.1's `meal_check`: ticks the item due today named exactly, else the first that contains the words.      |
| `meal.change_plan` | yes  | Changes the plan with no AI: add, remove, rename or move items, groups, the split and pins (all or none). |
| `meal.history`     | yes  | Adherence stats with no AI: perfect days, streaks, done-of-due per item, misses, weekdays, training.      |
| `meal.edit_plan`   | no   | v0.1's `meal_edit_plan`: Claude changes the plan from a request, one edit at a time (widget, `/plan`).    |
| `meal.end_day`     | yes  | v0.1's `meal_end_day`: logs the day (perfect or not), moves on, and rolls the week over after Sunday.     |
| `meal.ask`         | no   | v0.1's `meal_ask`: Claude answers over the plan, the last 120 ended days and the week (Ask panel).        |
| `meal.clear_week`  | yes  | Unticks the whole week in progress; history isn't touched (the widget's More, with a second tap).         |
| `meal.dashboard`   | no   | What the widget shows.                                                                                    |
| `meal.recent`      | no   | History: four weeks day by day (perfect, partial, missed, not tracked) and a few stats.                   |
| `meal.toggle`      | no   | Ticks or unticks one cell of the week.                                                                    |
| `meal.split`       | no   | Switches a split chip, or clears them ("reset"). When every chip is on, they start over, as in v0.1.      |
| `meal.move`        | no   | Moves a food to another meal (drag and drop); its ticks go with it.                                       |
| `meal.import_pdf`  | no   | Claude reads a new plan from the coach's PDF; the split and the week's ticks start afresh, as in v0.1.    |

## AI

All three calls are Sonnet 5.5, charged to `core:meal` under the shared caps and the per-plugin cap. They set `aboutOwner: true`, so the profile's "About me" goes with them. They serve the widget and `/plan` only: Silas's tools never call AI (#138), and core refuses `ctx.ai` during an assistant tool call. Silas answers adherence questions from `meal.history` and changes the plan with `meal.change_plan`, which names items as `/check` does but refuses a name that fits more than one, listing them.

- **The prompts are neutral.** v0.1's had personal details written into them (who the plan is for, which foods to keep), which hard rule 2 forbids in code. The owner's food rules now come from "About me". So add them there, for example which carbs you eat when a plan offers a choice.
- **Plan edits** (effort low, at most 8,000 tokens out): Claude sees the plan with its ids and keeps each kept or moved item's id. Ids it invents are replaced, and ticks for items it removed go (v0.1's Remap-Checks).
- **The PDF** (effort medium, at most 8,000 tokens out) goes to Claude as a PDF, which it reads whole, text and pages, at up to 10 MB. v0.1 rendered up to 8 pages to images with Windows' PDF reader. Telegram can't send one, as in v0.1.
- **Questions** (effort low, at most 2,000 tokens out) send what v0.1 sends: the plan, up to 120 history lines, the week's state and the question.

## The reminder

The portal master (ADR-0025) has two wants, both shipped as "no goal", and one nudge, shipped off (#782):

- **`remindAt`** (a time of day, `HH:MM`): "Say what is still unticked at". **`remindOptional`** (a switch): "Include optional foods in the reminder".
- **`meal.unticked`** ("Still unticked"): at the time set, a Telegram message with what is still unticked on the day's plan, and nothing on a complete or ended day. It is sent again 90 minutes later while something is still unticked, and the run ends after 120 minutes; it is held through quiet hours and counts against the nudge budget like every nudge (ADR-0033). A tick that completes the day ends it (`meal.checked`), and so does Done; Done ticks nothing.

Switch it on with a time of your own, say 20:00: `cli masters set meal want.remindAt=20:00 nudge.meal.unticked=on`, or on the hub's portal page (Goals and times, Nudges). No time ships in code.

What it says, built from the tables with no AI (`server/remind.ts`, through `knows.nudgeText`, #780): a heading with "3 of 8 left" (non-optional foods and due pins), one line per unticked food in the list's order, optional ones only with `remindOptional` on, then "Supplements:" with the unticked pins due, then the line naming `/check` and `/meal`. At most 600 characters: a long list is cut and says "… and N more". It stays silent (`met` is true, so the start is dodged or the repeat skipped) when the day was ended (End day or the 04:00 turn logged it) or every non-optional due entry is ticked. The run's day is the calendar's, so a time before 04:00 is about the meal day still in progress, the day before; on a day the portal isn't on (the stored day behind the calendar, nothing logged), the fallback text goes out. As with every alert, the text sent is kept as a note Silas sees on the owner's next message, so it knows what was said. Logs hold counts only, never a food.

## Events, jobs and commands

- **`meal.updated`:** sent after every change.
- **Named events** (ADR-0026), not retained, with ids and never an item's text:
  - **`meal.checked`:** an item of the plan was ticked or unticked (`meal.check`, `/check` or the widget). `{ itemId, day, done, pinned, at }`: the item's id, the weekday (`Mon`…`Sun`), whether it's done now, whether it's a pinned item (a supplement or a medication) rather than a food, and when.
  - **`meal.dayEnded`:** the day in progress was ended (`meal.end_day` or `/endday`). `{ date, day, perfect, streak, at }`: its date and weekday, whether it was perfect, the streak after it, and when.
- **`meal.turn_day`** (04:01, and on any read): moves the meal day on to the calendar's, logging the day left behind if anything on it was ticked. Before, the day only moved on End day, so one day nobody ended took every later tick.
- **`meal.export`** (nightly and after each change): the three files in v0.1's shapes, in the owner's export folders if they set any.
- **Commands, as v0.1's:** `/meal` (and `/meals`), `/check <item>`, `/endday`, and `/plan <change>` (and `/mealedit`).

## Differences from v0.1

- **Writes go to core directly.** v0.1's hub dropped command files in `data\meal-cmds` for the running widget to carry out; that mailbox goes, and the tools work whether or not the widget is open.
- **Ticks follow ids, not texts.** After an edit or a move, a tick stays with its item even if two meals hold the same food.
- **The PDF is read as a PDF,** not as page images.
- **Ask opens inside the widget,** and so does nothing else: widget windows can't open windows.
- **Importing a PDF clears the week's tick times** along with the ticks. v0.1 left the times behind.
