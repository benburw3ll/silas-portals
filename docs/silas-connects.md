# What Silas can connect today

Silas earns its place when an answer needs more than one portal. This page lists the questions across portals that work today, what Silas gets for them, and where it falls short. It is a dated snapshot: last checked with #207 on 2026-11-06, and not re-checked since.

## How a question reaches several portals

- **Name each portal you ask about.** Its name, one of its keywords or one of your own terms counts ("Zorbles" for a habit called Zorbles, "weight", "meal plan"). Silas then gets those portals and no others (#140). A question that names none goes to the small router, or to every portal when four or fewer are on.
- **For each portal it touches, Silas gets:**
  - the portal's master in the system prompt (ADR-0025);
  - its daily line for today and for each of the last 7 days, from the daily summary (#108), in the message;
  - its tools, so it can read more, such as two weeks of a habit or a month of weigh-ins.
- **Silas reads them together, one model call per round.** A round ends when it calls tools, and the next one reads their results; a question that names no portal can cost one small router call first (#140). No portal calls AI for it, and the extra text has fixed limits: 4,800 characters for the masters and 1,600 for the daily lines.

## Questions that work

| Question                                                                                  | Portals                 | What carries the numbers                                                                                                                    |
| ----------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| "This past week, did my Zorbles slips line up with my meal plan, and did my weight move?" | Quit That, Meal, Weight | Daily lines: each day's meal items checked off, and uses and urges waited out. Tools: each day's uses against the limit, and each weigh-in. |
| "Did I weigh in on the days I stuck to my meal plan?"                                     | Meal, Weight            | Daily lines for the last 7 days; `weight_history` for weigh-ins further back.                                                               |
| "On the days I wrote in my gratitude journal, did I wait out more urges?"                 | Gratitude, Quit That    | Daily lines: entries per day, and uses and urges waited out per day.                                                                        |
| "Was there more at the door on the days I had more Zorbles?"                              | Ring, Quit That         | Daily lines: camera events per day, and uses per day.                                                                                       |
| "How was my recovery on the days after I went over my Zorbles limit?"                     | WHOOP, Quit That        | `whoop_data` has the last 7 days of recovery and sleep; `quit-that_history` the uses. Needs WHOOP connected.                                |

Only the first row is tested: `apps/core/test/brain-proof.test.ts` asks it on a fixture home with two weeks of synthetic data. It checks that Silas gets the three masters and no other, every day's line within the limits, only those portals' tools, and tool results with each day's numbers. It fails when a portal's daily line goes missing. The other rows take the same path with other portals. To ask it by hand, `pnpm dev:fixture` loads the same fixture into a dev home (`docs/testing/telegram-door.md`).

## Where it falls short

- **Daily lines that say little.** Weight's says only whether you weighed in, and WHOOP's only when its data was last refreshed. The numbers come from their tools, so Silas has to call them.
- **No history for some portals.** WHOOP keeps only its latest 7 days, and the lights keep only now, so a past day has no line for them.
- **The last 7 days only, in the message.** Anything older comes from a portal's own tool, if it has one that reads a range.
- **Counting, not statistics.** Silas lines days up by eye. Trends and correlations are #107, and remembering what it learned is O6.
