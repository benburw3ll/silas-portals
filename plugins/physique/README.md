# Physique

Progress photo check-ins with an AI "Judge me" review and scores, plus an inspiration board. Ported from v0.1's Physique widget; the body follows the v1 screens (`docs/design/v1-screens.md`, section 2).

## The widget

The body is shown in the console's pane, kept open beside the console, or on the hub screen as the portal's page (`docs/design/desktop-console.md`, sections 8 and 9). It passes `family="glass"` and takes the `console` family on where the page that shows it says so; its one glance view is the free `line` (its state words and daily line, in the rail and a Glance tile).

- **Header:** the title "Physique" and a status line naming the shown check-in (the latest by default), as "Check-in #14 · Sunday", with "· scores pending" until it is judged; "No check-ins yet" before the first.
- **Photos:** the check-in's first three photos as tall tiles; a click enlarges one in place. Under them one line, its day and the weight on it, as "Mon 3/2 · 182.4 lb", with "(weighed Sun 3/1)" when the weigh-in is from a day before. A check-in without photos is that line with "· no photos", no empty tile.
- **Weight per photo:** the Weight portal's weigh-in on the check-in's day, else the newest of the 7 days before (through core, `uses: ['weight.history']`), else the weight saved with the check-in; none past that. The body, `physique.checkins` (so Silas knows it) and Judge me (one sentence in the request) all use it. The body draws no weight chart or change: the Weight portal has its own.
- **Before and after:** under the photos, an open fold titled as "Before and after (4 weeks)": the shown check-in's photo beside the one from about four weeks earlier, as one picture (below), with its days under it as "Thu 2/5 → Thu 3/5 · 4 weeks apart" and a button that steps through the photos when both check-ins have several. With no check-in that far back, one line saying so; nothing for a candid photo without one.
- **The score:** Overall big, out of 10, in its tone (green from 8, blue from 6, orange from 5, red below), and the other categories (shoulders/arms, chest, back width, midsection, grooming) as chips in theirs; "pending" chips while the check-in is unjudged.
- **Buttons:** + Add check-in, Judge me, + Add inspiration, and the Compare to inspiration switch once there is an inspiration photo. Before the first check-in, one line in place of the photos and the score, "+ Add check-in" as the primary and no Judge me.
- **Appearance check** (#688): a fold of its own under the buttons, open on the portal's page and closed on the desktop, its title carrying the newest judged week as "Appearance check (7/10 · week of Mon 3/2)". The latest check's photo (a click enlarges it), its overall big in its tone with the categories as chips, "Do next", and "Last time" with each item's state; "Not judged yet" with a Judge again button while it has no scores. Then one row per earlier week of the last 8, as "Week of Mon 2/23 · 6/10", or "missed" or "not asked" for a week without a score. Off, or with no hours: "Switch it on and set its hours in the hub: Portals, Physique, Goals.", and no form. A drawn check never shows.
- **More** (closed by default): the check-in's day, weight and status; the top 3 focus; its fourth to sixth photos, when it has them; the advice; the history (click a row to show that check-in); the inspiration board; and the judge prompt.
- **One-line words** (`compact`, #295; nothing draws them since ADR-0039, when the rail's `line` glance took that place): the latest Overall score, as "7.8", and "Check-in #14 · Sunday" ("--" and "· scores pending" while it waits to be judged); "--" and "No data yet" before the first check-in. It never shows a photo.

## Data and exports

Check-ins, inspiration and judgements are saved in the database and blobs only (ADR-0013). Only if the owner set export folders is Physique also written there in v0.1's layout (`<folder>\Physique\…`), after each change and nightly at 03:50 (`physique.export`).

## Photos by message

- **Claimed by its words (#766):** a photo whose caption has **physique** or **check in** (**check-in**, **checkin**, any case) in it goes into a check-in, at no AI cost, such as "my weekly check in" or "physique after the gym". Its note is the words after a leading "physique", or else the whole caption. A question that names **candid** or **check in** ("candid, what should I change", with or without a question mark) is saved all the same, and Silas answers it after the saved reply, in one AI call under the caps (#1120); one that names neither ("how is my physique?") goes to Silas alone, and so does any other caption. A caption that asks nothing ("candid at lunch") costs no AI. A photo with no caption is the Photos portal's (ADR-0041; it was a check-in from #746 until then).
- **Three kinds of photo (#682):** the weekly check-in, a candid photo on another day, and the answer to the random appearance check (below), which keeps its own table and history. Words and the day tell them apart, never AI:
  1. A bare photo while an appearance ask is open answers the ask.
  2. A caption with **candid** in it is a candid photo, on any day; one with **check in** (**check-in**, **checkin**) is a check-in, on any day. "candid" wins when both are there.
  3. A caption with only **physique** is a check-in on the owner's **check-in day** and candid on every other day.
  4. With no check-in day set, it is a check-in, as before.
- **The check-in day** is the master's want `checkInDay` (`mon` … `sun`, unset by default): the portal's page under Goals and times, or `cli masters set physique want.checkInDay=<day>`. No day is written in code.
- **What each kind feeds:** an entry's JSON carries `"kind": "checkin"` or `"candid"`; one saved before kinds reads as a check-in. Only a check-in sends `physique.checkedIn`, counts as the week's check-in in Progress and is offered to the weekly read; a candid photo sends `physique.updated` only. Judge me works on either. The widget's add card shows the kind it will save with (the day's pick) and the owner can switch it; `physique.addCheckin` takes an optional `kind`, and with none the same day rule picks it. The history marks each entry Check-in or Candid, and the daily line says "Checked in." or "Candid photo.".
- **A day's photos join one entry of their kind:** today's newest entry of the same kind from messages, while it is unjudged and has fewer than 6 photos (the most that are judged). Otherwise the photo starts a new one: on a new day, after a judgement, or when the last one has 6 photos. A candid photo never joins a check-in, nor a check-in photo a candid entry. An entry from the widget is never joined, and a judged one is never changed.
- **Notes:** a later caption's note goes on a new line of the check-in's note, unless the note already ends with that line.
- **The reply** says which kind it was saved as ("Saved as this week's check-in.", "Saved as a candid photo.") and where the photo went: "Photo 2 in today's check-in (up to 6 are judged)", or "Photo 1 of a new check-in for today", with the reason when the last one was full.
- **Events:** `physique.checkedIn` is sent once, when a check-in is created; a photo that joins it, and every candid photo, sends `physique.updated` only. An entry from a message has `"via": "message"` in its entry.
- **Judge by message:** each reply carries a **Judge this check-in** button, which runs `/physique judge <index>` for the check-in it was shown under; `/physique judge` typed judges today's newest check-in with photos. Nothing is judged without the press or the typed command. It is the same code path as Judge me (the AI caps, at most 6 photos, the 5 MB rule), and the reply gives Overall, the other categories on one line and the top 3 priorities, plus the note when the references were dropped.
  - A check-in already judged answers its saved scores with no AI call; a new judgement is the widget's Judge me.
  - Over an AI cap: "⚠️ " and the cap's line. A refusal: "⚠️ Claude declined to judge these photos. Nothing was saved." Nothing to judge: a line saying to send a progress photo first. None of these makes an AI call. One judgement of a check-in runs at a time: a second press, or the widget's Judge me, meanwhile answers at once that it is being judged, with no AI call, and the scores come in the first press's reply.
  - The scores are set onto the check-in as it is after the call, so a photo that joined meanwhile stays in it.

## Before and after

A check-in's photo comes back beside the photo from about four weeks earlier, stitched into one picture: before on the left, after on the right, both at one height, each with its day written in its corner. No AI sees it and nothing new is stored: the picture is made from the kept photos when it is asked for.

- **Which check-in is the before:** the check-in with photos whose day is nearest four weeks before, among those at least three weeks before. A weekly check-in finds the one exactly four weeks back; when that week was missed, its neighbour; after a longer gap, the newest one older than that. A candid photo is never the before. With none that far back there is no picture.
- **Which photos:** photo 1 beside photo 1, photo 2 beside photo 2, as far as both check-ins go (five at most); a photo with no partner in the same place goes beside the earlier check-in's first.
- **On a new check-in photo:** the reply that saves a check-in photo from a message carries its picture, with "Before and after: 2026-02-05 on the left, today on the right (4 weeks apart)." under the saved line. A candid photo's reply never does, and when there is nothing that far back the reply is as before.
- **By asking Silas:** `physique.beforeAfter` (a Claude tool) sends the pictures to the chat as one album, for the newest check-in with photos or the day asked for, four weeks back or the weeks asked for.
- **By command:** `/physique before` (`before after`, `before and after`) sends the newest check-in's first photo's picture, or says why there is none.
- **In the body:** the fold under the photos, above.
- **The stitch** (`server/stitch.ts`): JPEG photos only, which every photo from a door is and every copy the widget makes; a PNG, GIF or WebP original with no copy has no picture. A phone's sideways photo is turned upright by its EXIF orientation. Each photo is scaled to at most 1024 px high. It uses `jpeg-js`, pure JavaScript, since core has no image library (ADR-0016); stitching holds core's thread for about a quarter of a second a picture, so the last dozen are kept in memory.

## The appearance check (#686)

Once a week Physique asks through the door for a photo taken right then, at a moment the owner can't predict but only inside hours they set. It ships off.

- **Wants** (the hub: Portals, Physique, Goals; or `cli masters set physique want.<name>=<value>`): `appearanceCheck` (the switch, off), `appearanceFrom` and `appearanceUntil` (times of day, the window; unset, or an end not after its start, means no ask) and `appearanceAnswerMinutes` (5–120, 30 when unset). Nothing is drawn or asked while it is off or its window unset. The job reads them with `ctx.wants()` (#683).
- **The draw:** a week runs Monday to Sunday in the owner's zone (ISO week). Its first job run with the check on draws one moment, uniformly, inside the window on a day from today to Sunday, never in the past, kept as a `drawn` row. Nothing names the moment before it fires: no action output, dashboard key, glance, daily line or log line.
- **The ask:** job `physique.appearance` (every minute, quiet, no catch-up) raises alert `physique.appearanceAsk` once now is past the moment and still inside that day's window: "Appearance check: send a photo of yourself now, as you are. You have 30 minutes." with a **Not now** button. An ask held back (snoozed) is taken back at once, so it never goes later. A moment whose day went by unasked (the hub was off) is drawn again in what is left of the week; a week that runs out is `not_asked`.
- **The answer:** while an ask is open, the `physique` command's photo claim takes any photo as its answer, with or without a caption, except one whose caption marks a check-in, which stays a check-in. The caption isn't kept. The photo is kept as `appearance/<yyyyMMdd-HHmmss>.<ext>` (the original only), the row becomes `answered` and the alert is resolved. After the minutes a bare photo is the Photos portal's again.
- **A miss:** no photo in the minutes, or Not now, resolves the alert and the row is `missed`. On the week's first attempt a second moment is drawn the same week, at least an hour later; with none left, the week is missed.
- **Judged (#687):** right after the answer is kept, one `ctx.ai.askJson` call (Sonnet 5.5, effort medium, `maxTokens` 4,000) judges the one photo on appearance and grooming as seen then, not physique progress: scores 1–10 for hair, facial hair, skin, clothes fit, posture and overall (clamped and rounded to whole numbers), at most 4 notes, 1 to 3 "do next" items, each with a few words to search YouTube for a how-to (or none), and, from the second check on, last time's items (sent as numbered data) each marked done, not done or can't tell. The result is saved on the row.
  - **The prompt:** `DEFAULT_APPEARANCE_PROMPT` (`server/appearance-judge.ts`): neutral, practical, never about the body's shape, no personal details. `physique.setAppearancePrompt { prompt }` saves the owner's own wording (`physique_settings.appearance_prompt`); `null` goes back to the default.
  - **The reply:** "Appearance check: **7/10**", the categories on one line, **Do next**, each item with a "▶ how-to videos" link to the YouTube search for its words when the judge gave some (a search page, never a video the model guessed), and, when there were items, **Last time** with ✅, ❌ or ❔.
  - **When it can't judge,** the photo stays kept, the row has no scores, and the reply says why with a **Judge again** button (`/physique look again`): the cap's own line, or "Claude declined to judge this photo." Nothing retries on its own.
  - **By message:** `/physique look` shows the latest judged check (no AI); `/physique look again` judges the latest answered one again.
  - **Silas:** `physique.appearanceChecks` (a Claude tool) answers the newest judged checks with their scores, notes, do-next items with their YouTube searches and last time's items, never the photo, so a reply under the check ("why is my clothes fit bad?") is answered from what the judge saw. A reply to the check's message carries Physique to Silas whatever its words name (`docs/brain.md`, section 2).
  - **Cost:** one image and up to 4,000 tokens: about 1–2¢ a check, a few cents a month at one or two checks a week. Logs carry the cost and counts only, never a score, a note or an item.
- **The widget's section:** see "The widget" above (#688).

## Judge me and cost

- **No consent step (#756):** the owner is the portal's only user, so Judge me judges at once. Photos go to Claude only on the owner's own press (Judge me, Judge this check-in, `/physique judge`, Judge again) or for an appearance check the owner switched on, and always within the AI caps. The `consent_version` and `consent_at` columns are kept, unused.

- **What's sent:**
  - at most 6 photos of the check-in;
  - with Compare on, the 3 newest inspiration images, labelled as v0.1 did ("REFERENCE image 1 (target look, NOT me): …");
  - each as the widget's copy, at most 1024 px on its long side, as v0.1 sent them. Photos that came from v0.1 have no copy, so they're sent as they are, if under the API's 5 MB.
- **The call:** through `ctx.ai.askJson` as `core:physique`, so it counts toward the AI caps and the $0.50/day per-plugin cap. Sonnet 5.5 at effort medium, as v0.1's vision task, with `maxTokens` 8,000 (v0.1 allowed 16,000), so core reserves about 10¢ rather than 18¢.
  - **Measured on the dev key:** one 512×768 test image cost **$0.0105** (2026-11-04). A full judge, 9 images of 1024 px, comes to about 3–4¢.
- **A refusal:** if Claude declines with the references, it is asked again without them, and the result says so (v0.1's `ref_note`).
- **The result:** scores are mapped onto v0.1's six categories, clamped to 0–10 and rounded to one decimal with halves to even. The check-in becomes `reviewed`, its focus is the first 3 priorities, and the advice is stored as v0.1's `ai`.

## Progress (#942)

Physique reads how the body changes week by week, passively, from what is already logged.

- **The weeks:** `physique.progress` (a Claude tool) answers every week, Monday to Sunday by the owner's days, from the first check-in or weigh-in to the newest, the empty weeks between included. A week's weight is the average of the Weight portal's weigh-ins that week (through core, `uses: ['weight.history']`), else of the check-ins' weights, in the owner's unit; its scores are its newest judged check-in's; it counts its check-ins' photos. When the Weight portal is off or can't be read, the check-ins' weights are used, silently.
- **The changes:** to the newest week with data, over 1, 4 and 12 weeks where the first week is that far back, and since the first week: weight (and per week) and the scores by category, null where an end has none (the body shows the scores only). One deterministic line under 140 characters with no weight in it, such as "Overall 6 → 7 over 12 weeks · Lowest: Back width 5"; "" before the first judged check-in. It is the console's line for the portal.
- **The read:** `physique.readProgress` takes a week's newest check-in with photos and compares it with the newest check-in with photos at least 21 days older (about a month back) and the first check-in with photos, at most two, newest first. With no photos that week it answers `no-photos`, with nothing earlier `no-earlier`, and sends nothing. Otherwise one `ctx.ai` call (`server/progress-read.ts`) gets the photos and the weeks in numbers, and its read (what changed by region, how it fits the weight trend, how sure it is and what to focus on next) is saved for its week, replacing an earlier read of that week, then `physique.progressRead` is sent.
- **When:** the job `physique.progress` runs Mondays at 05:00 in the owner's zone, and catches up after the hub was off. It reads the week just ended once, only if that week had a check-in with photos and has no read yet. The widget's Read now reads on the owner's press.
- **Cost:** at most one Sonnet call a week from the job, about what a Judge me costs, always inside the AI caps (ADR-0023). A read the caps refuse is logged by its state and not tried again by the job.
- **The switch:** on by default; `physique.setProgressAuto { on }` (the widget's switch) turns the weekly job off. Read now still works.
- **Silas:** the master's charter says Physique knows the weekly progress, and on the day a read lands the daily line is the trend line instead of the last check-in, with no AI.

## Actions, events and jobs

| Name                                              | What                                                                                                                                                                                                                                             |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `physique.checkins { limit? }`                    | v0.1's `physique_checkins`: the newest check-ins by date (default 5, 1–20) with photo counts, never the photos, and the weight in the owner's unit. A Claude tool.                                                                               |
| `physique.progress { weeks? }`                    | Body change over time (#942): the weeks (default 12, up to 104), the changes, the line, the newest read and up to 12 earlier ones, and the switch. A Claude tool.                                                                                |
| `physique.beforeAfter { date?, weeks?, photo? }`  | The before-and-after pictures: a check-in's photos (default: the newest with photos) beside those of about `weeks` (default 4) earlier, as `chatPhotos`; `{ found, reason, before, after, days, places }`. A Claude tool, no AI call.            |
| `physique.readProgress { weekOf? }`               | The weekly read of a week (default: the newest week with photos). `{ read, reason, usd }`. Not a tool.                                                                                                                                           |
| `physique.setProgressAuto { on }`                 | Whether the Monday read runs by itself. Not a tool.                                                                                                                                                                                              |
| `physique.dashboard {}`                           | Everything the widget shows. Not a tool.                                                                                                                                                                                                         |
| `physique.photo { id }`                           | One image as base64, for the widget. Not a tool.                                                                                                                                                                                                 |
| `physique.addCheckin { weight?, note, photos }`   | A check-in in v0.1's shape: today, its local `saved_at`, the weight in lbs (50–700, entered in the owner's unit), photos as `photos\<yyyyMMdd-HHmmss>-<n>.<ext>`.                                                                                |
| `physique.addInspiration { label, note, images }` | Inspiration entries in v0.1's shape (`id`, `file`, `label`, `note`, `original`, `added_at`).                                                                                                                                                     |
| `physique.archiveInspiration { id }`              | Moves an image to `inspiration\archive\`, never deleting it, as v0.1 does.                                                                                                                                                                       |
| `physique.setCompare`, `physique.setPrompt`       | v0.1's `settings.json` and `prompt.txt`.                                                                                                                                                                                                         |
| `physique.judge { index }`                        | Judge me, as above.                                                                                                                                                                                                                              |
| `physique.judgeAppearance { id }`                 | Judges an answered appearance check again (#687), for the widget's Judge again. `{ overall, doNext, model, usd }`.                                                                                                                               |
| `physique.appearanceChecks { limit? }`            | The newest judged appearance checks (default 3, up to 8): scores, notes, do-next items with their YouTube search, last time's items; never the photo. A Claude tool.                                                                             |
| `physique.setAppearancePrompt { prompt }`         | The appearance check's prompt; `null` for the built-in one.                                                                                                                                                                                      |
| `physique.updated`                                | Sent after any change. It carries a time only.                                                                                                                                                                                                   |
| `physique.checkedIn`                              | Named event (ADR-0026), not retained: a new check-in was created. `{ index, day, photos, withWeight, at }`, never the weight, the note or a photo. A door photo that joins a check-in sends `physique.updated` only.                             |
| `physique.export` (03:50, catches up)             | The export to the owner's export folders, if any.                                                                                                                                                                                                |
| `physique.appearance` (every minute)              | The appearance check's draw, ask and misses, as above. Quiet, no catch-up.                                                                                                                                                                       |
| `physique.appearanceAsk`                          | Alert: the appearance check's ask, with Not now. Key `appearance:<week>:<attempt>`, ids only.                                                                                                                                                    |
| `physique.appearanceChecked`                      | Named event, not retained: an appearance check was asked, answered, missed or not asked. `{ weekOf, attempt, state, askedAt, answeredAt, at }` (`weekOf` is the week's Monday), never a score, a note, a photo or the moment before it is asked. |
| `physique.progress` (Mondays 05:00, catches up)   | The weekly read of the week just ended, as above.                                                                                                                                                                                                |
| `physique.progressRead`                           | Named event, not retained: a weekly read was saved. `{ weekOf, at }`, never a score, a note or a photo.                                                                                                                                          |

Every action that changes something is `mutates` and `tool: false`.

## Data

- **`physique_checkins` and `physique_inspiration`:** v0.1's entries as JSON, in its order.
- **`physique_files`:** v0.1's path of each image (`photos/…`, `inspiration/…`, `inspiration/archive/…`) and its blobs: the original, the 1024 px copy and the thumbnail.
- **`physique_settings`:** Compare, the prompts, the weekly read's switch (`progress_auto`, null meaning on) and v0.1's overrides (the old consent columns, unused since #756).
- **`physique_progress_reads`:** one row per week read (#942): `week_of` (the Monday), `data` (the read as the contract's `ProgressRead` JSON), `judged_at` (UTC) and `model`.
- **`physique_appearance`:** one row per appearance ask: `week`, `attempt` (1 or 2), `due_at` (the drawn moment, UTC), `asked_at`, `answered_at`, `state` (`drawn`, `asked`, `answered`, `missed`, `not_asked`), `photo` (a `physique_files` path), and the judgement's columns (#687), with `watch`: each do-next item's YouTube search words, "" for none, null on a check judged before they were asked for.
- **Images** live in `<data home>\blobs\physique\`. Core's nightly backup covers the database, not `blobs\`: set an export folder for a second copy.
- **Logs** carry counts, states and costs, never notes, prompts, scores or images.

## Differences from v0.1

- **Where photos live:** in the data home, not `Documents\Physique`, unless the owner sets an export folder (ADR-0013). "Open photos folder" and "Open data folder" are gone.
- **Smaller copies:** the widget makes the 1024 px copy and a thumbnail when a photo is added. v0.1 kept only the original and shrank it at every judge.
- **Pasting:** works inside the add panel (images and copied image files). Pasting an image _link_ is gone: core doesn't download arbitrary URLs. So is the main window's "inspiration or check-in?" paste question.
- **Viewing a photo:** opens it larger inside the widget, instead of in another app.
- **No seed check-in:** v0.1 wrote one with made-up scores into an empty folder; the plugin doesn't.
- **Weights** are shown and entered in the profile's unit, and stored in lbs as v0.1's file has them.
