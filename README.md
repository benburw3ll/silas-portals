<p align="center"><img src="docs/readme/shots/console-mockup.png" width="960" alt="The approved console mockup with synthetic numbers: a row of three glance tiles (Weight 172.8 lb not logged today, Recovery 82%, Meals 2 of 3), a strip reading 1 RED because a weigh-in is overdue, a rail of portals, and Red Light's body in the pane with a desk lamp held red" /></p>
<p align="center"><sub>The approved mockup. Synthetic numbers.</sub></p>

<h1 align="center">Silas Portals</h1>

<p align="center"><b>A goblin in the walls who notices things.</b></p>

Silas is a small, logic-mad goblin who lives in the walls of my house. Everything he can see is a portal: the lights, the doorbell, the scale, the meals, the habits I'm quitting. He connects what one portal knows to what another can do, and he never changes anything without my yes.

<p align="center"><code>Runs on a PC at home</code> · <code>Texts me on Telegram</code> · <code>Turns the lights red when I slack</code></p>

It runs on a PC in my house that never sleeps. I text it on Telegram like a friend, and it texts back about the lights, the doorbell, my weight, my meals and the habits I'm quitting. When I miss a goal by its time, the lights in the room turn red and stay red until I've done the thing.

## What it looks like

<p align="center"><img src="docs/readme/shots/console-open.png" width="960" alt="The console open on a dark desk: two glance tiles above it (Meal's next check, Meal 2, 0 of 2; Weight 81.9 kg with a falling 30-day line), a strip reading ALL CLEAR with the date and time, a rail with Meal, Quit That, Weight and Gratitude and their lines, and an Overview pane counting four portals, all ready" /></p>
<p align="center"><sub>The desk. One quiet strip at the bottom of the screen; it only gets loud when something is overdue. Captured from a dev build with made-up data.</sub></p>

<p align="center"><img src="docs/readme/telegram.svg" width="440" alt="An illustrated Telegram chat: Silas asks whether to turn off the basement lights, on for three hours; I say please; Silas says done; then I send /day and Silas answers with one line per portal: the scale at 81.9 kg, meals 5 of 6, habits 1 slip under the limit, gratitude 3 of 3" /></p>
<p align="center"><sub>The phone. Silas asks before he acts; one word back and it's done. Illustrated sample conversation.</sub></p>

<p align="center"><img src="docs/readme/shots/hub-portals.png" width="960" alt="The hub's Portals page: fifteen rows in three groups, Home, Body and Mind, each with its glyph, its name, its state and a switch; Hue, Ring, PC activity, Presence and WHOOP read Set up in the hub in amber, Meal reads 2 of 6 meal items checked off, Quit That reads 1 had, 1 waited out, Gratitude reads 1 entry, and Echo and the dev-only Example are switched off" /></p>
<p align="center"><sub>The hub. Every portal on one page, on or off, with what it knows right now. Captured from a dev build with made-up data; the portals that need a bridge or an account say so.</sub></p>

<p align="center"><img src="docs/readme/shots/pane-weight.png" width="655" alt="Weight's body as the console's pane shows it: the current weight 81.9 kg as of today, the 7-day change of minus 0.4 kg, the 30-day change still needing more days, minus 0.8 kg since the start, a 30-day line from 82.8 to 81.9, and the weigh-in box with its Log button, all synthetic numbers" /></p>
<p align="center"><sub>A portal's body in the console's pane. Captured from a dev build with made-up data.</sub></p>

## The portals

<p align="center"><img src="docs/readme/portals.svg" width="960" alt="Fourteen portal tiles: Lights (hue), Doorbell (ring), Echo, Home or away (presence), Screen time (activity), Red light, AI budget (usage), Scale (weight), Meals (meal), Habits (quit-that), Gratitude, Recovery (whoop), Progress photos (physique) and Photos" /></p>
<p align="center"><sub>Illustration. The real name of each portal is under its glyph.</sub></p>

- **Lights** (Hue): rooms, scenes, a colour picker, and a question on Telegram when a room has been on too long.
- **Doorbell** (Ring): the latest snapshot, what happened at the door, live view.
- **Scale** (Weight): a number a day and a 30-day trend.
- **Meals** (Meal): the coach's plan as a checklist; a new plan read from the PDF.
- **Habits** (Quit That): check in before each one; it says how long to wait and shows the trend.
- **Gratitude**: three good things a day, a prompt for each, the streak.
- **Recovery** (WHOOP): sleep, strain and recovery from the band.
- **Progress photos** (Physique): check-in photos judged and scored; once a week, at a moment I can't predict, it asks for one.
- **Photos**: every photo sent to the bot, kept in a gallery, and as plain files in a folder I pick.
- **Home or away** (Presence): from the phone being on the home network. Off until switched on.
- **Screen time** (PC activity): what the PC is used for, as events. Off until switched on.
- **Echo**: "Alexa, turn on Focus mode" lands in the hub as a switch, and the hub can make the Echo speak. Off until switched on.
- **Red light**: the score of every goal that turned the lights red, and how fast it was fixed.
- **To-do**: one task at a time on a timer, rotating across today's few areas; a photo of a space turned into a short list.
- **Amazon**: orders from the export, and a basket that becomes an Amazon cart link.

There is no last portal.

## How it works, in one picture

<p align="center"><img src="docs/readme/how-it-works.svg" width="960" alt="Diagram: six portal chips on the left (Lights, Doorbell, Scale, Meals, Habits, Gratitude, and eight more) feed Silas in the middle, one brain for the house that notices, remembers and asks first, with automations under it and an inbox where one item waits for OK in amber; three doors on the right, the console on the desk, the hub on the PC and Telegram on the phone, and a fourth, MCP, marked planned; one red line runs from Habits through Silas back to Lights, a missed goal turning the room red" /></p>
<p align="center"><sub>Illustration.</sub></p>

Each portal knows one corner of my life and can do a few things there. Silas sits in the middle and reads them all. The doors are how I reach him: the strip on my desk, the hub window, and Telegram on my phone. When one portal's news should move another (the doorbell after dark, the porch light), that's an automation: a plain rule, run with no AI, that I switched on myself.

## The rules he lives by

- **He asks first.** Anything Silas wants to change waits in an inbox for one tap of OK. Nothing changes behind my back.
- **The rules are dumb on purpose.** An automation is "when this, then that", run on the PC with no AI, and every one ships switched off.
- **It stays in the house.** Everything lives on one PC at home. Data leaves it only to serve me: Claude for a question, Telegram for a message, and a portal's own service for its own account (the band, the doorbell). Keys are encrypted, and backups are encrypted before they go anywhere.
- **He never scolds.** That is the voice I gave him: a slip gets a next step, and health and money are always said plainly, with no act.

## Silas, the story

He is a mad-scientist goblin with a crowded bench and jars on every shelf. All day he darts through the portal rings and hauls back what each one holds: a doorbell ring at dusk, a dinner logged late, a lamp left on in an empty room. On the bench he wires the hauls together until they show what no single portal could. Some finds come back as a sentence; some become experiments, which wait for my yes; the ones I approve are wired in for good. The rest of the story: [`docs/brand.md`](docs/brand.md) and [`docs/lore/`](docs/lore/README.md).

## For engineers

- **Shape.** A Tauri 2 shell (Windows) owns the tray, the hotkeys and the windows. A headless TypeScript core owns every behaviour: SQLite data, jobs, events, the AI service and its ledger, the assistant, Telegram. React renders the hub and every body shown on the desktop; core serves the UI to the windows (ADR-0027). One plugin per portal under `plugins/<id>`: a manifest, actions, events, jobs, a UI and a portal master. [Architecture and roadmap](docs/ARCHITECTURE.md) · [Decision records](docs/adr/README.md) · [Agent guide](AGENTS.md).
- **Run it.** Node 26 and pnpm 12. `pnpm install`, then `pnpm check` (plugin rules, personal-value checks, lint, types and tests, all before any PR), `pnpm dev` (a dev core with the fake AI and Telegram clients, and the UI at `hub.html`), `pnpm desktop dev` (the shell; needs Rust). Every dev run uses a throwaway data home, and `pnpm readme:shots` makes the captures above from one ([`scripts/readme-shots.ts`](scripts/readme-shots.ts)).
- **Contracts.** Action, event and job names are `<id>.<name>` and versioned (`apiVersion`, with aliases for renames). Portals reach each other only through core: declared `listens` and `uses`, never imports or another portal's tables, and `pnpm check` refuses the rest. Every AI call goes through core's capped ledger ($1 a day and $15 a month by default). A new portal starts with `pnpm new:plugin <id>` and the `create-plugin` skill.
- **Where the work stands.** The Roadmap table in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md#roadmap) and the [Silas Portals Project](https://github.com/users/benburw3ll/projects/1).
- **History.** v0.1 (a PowerShell desktop and a Node hub) was retired on 2026-11-05; the [`v0.1-final` tag](https://github.com/benburw3ll/silas-portals/tree/v0.1-final) keeps it, and [`docs/migration/status.md`](docs/migration/status.md) records the move.

```bash
pnpm install
pnpm check
```
