# AGENTS.md - Silas Portals

Guidance for AI coding agents (and humans) working in this repo. `CLAUDE.md` points here.

## Where things stand

Silas Portals is one personal hub on an always-on Windows PC with many portals. Each portal is one area of the owner's life. The owner reaches the hub through doors: always-on desktop widgets, the hub window and Telegram today. Silas, the assistant, can read and act on everything the portals know (names: ADR-0018; the words are defined under "Terms" below). It is one system:

- `apps/desktop`: the Tauri 2 shell (tray, hotkey, autostart, windows, core's lifetime).
- `apps/core`: the headless TypeScript core. It owns all behaviour and data, the AI service, the assistant and Telegram.
- `apps/ui`: the React app for the hub window and every widget window.
- `packages/sdk`, `packages/ui`, `packages/tsconfig`: the plugin SDK, the design system and shared configs.
- `plugins/<id>`: one plugin per area (usage, weight, gratitude, hue, meal, whoop, physique, ring...).

Design: `docs/ARCHITECTURE.md`. Decisions: `docs/adr/`. The v1 screens (the widgets, the Automations page, the Proposals inbox): `docs/design/v1-screens.md`. The rebuild from v0.1 (PowerShell widgets and a Node hub) finished at M8 on 2026-11-05: v0.1 is retired and deleted from the repo, and the tag `v0.1-final` keeps the last commit that had it. `docs/migration/` and `docs/legacy/` are history.

Brand: `docs/brand.md` has the product's story (Silas, the AI psychosis goblin: a mad scientist who wires the portals together), its tone, a sample voice and where to keep things plain. Use it lightly wherever you are already choosing words or pictures.

Lore: `docs/lore/` is the story the owner plans in; its chronicle is canon. In an issue it is one `**Lore:**` line under the milestone line, saying where the work came from. It is never a requirement: build from the sections below it. Only Design issues (the Project's Design area, or the label `lore`) describe the story in their scope, because there the story is what gets built. Three repo skills keep the planning in step: `scribe` (the board: audit, file, place, outcomes), `lorekeeper` (lore in, engineering out; it holds the dictionary between the story and the terms below, `.claude/skills/lorekeeper/references/lore-map.md`) and `assayer` (the reality check: where the work really stands, and what is realistic next).

**What's next** is v1: the candidate the owner tests hands-on for about a week, then what that week turns up. v1 is the lane N1–N6, O1–O4, O18 and O19, all GitHub milestones whose issues are the work list (order in `docs/ARCHITECTURE.md`, "Roadmap"; the gates in `docs/testing/release-gate.md`). A Telegram door that holds (N1), a new portal in a day (N2), a contract every portal ships with (N3) and a door that fits a phone (N4) were built on 2026-11-06, with a safe base (O2), the first of AI on a budget (O3) and portals talking through core with automations (O4); none of it has run on the real machine yet. N5 is what the testing week still needs: the owner makes, changes, switches and deletes rules and automations by talking to Silas, with a preview and a confirmation; nothing Silas suggests applies without an OK; the widgets stay where they are put; the security basics hold. N6 makes the desktop read at a glance: compact widgets in their clusters, each body in step with the approved look. O12 (done 2026-11-19) made the desktop one scene, for v1 (a gate bottom left at the size the owner drew, a bounded belt of portal orbs, glance slots the owner picks, one focused portal at a time, the hub's pages on a screen of their own beside it: `docs/design/desktop-scene.md`, ADR-0031). O16, closed 2026-11-19 (the console replaced the board, ADR-0039), followed from the owner's use of the scene (2026-11-16): every portal's full widget back on the desktop as one grouped board. O18 follows from an evening on the newest build (2026-11-16): a much bigger gate with name plates that belong to it (the old gate one setting away), the belt arranged on a small copy of it, the hub as a grid of portals with a settings page each, and Red Light as a score board that holds its rules. O19 follows from the owner's use of Red Light (2026-11-17): every bulb listed in its body, a rule per bulb typed after picking it, and at a glance which bulb has which rule, its time and whether it is red now. O22 follows from the owner's look at that desktop (2026-11-18): the desktop as a console, a third gate style with a status strip that is quiet when all is clear, a rail with a row per portal, a portal's body in a rectangle, and any body the owner chooses kept open on the desktop (`docs/design/desktop-console.md`, ADR-0038), and since 2026-11-19 the console is the desktop's only look and mode, with one list for what sits on it (ADR-0039, ADR-0040). v1.1 opens with the owner's two priorities of 2026-11-16, the red light (O14: a goal missed by its time holds a room's lights red until it is done, and a portal keeps the score) and the Echo (O15: a Matter bridge on the home network). After them the Workshop portal (O20) brings the project's own work to the owner: a staged build installs on one press from a message, a call that waits on the owner is answered with a button, and a light shows what a run came to. Then comes Silas the coach (O5, O6): nudges, briefs, proposals for goals and memory, learning, with Silas's senses between them (O17: presence, places, PC activity, the house's sensors and buttons). O7–O11 are later. The aim: Silas becomes a coach for focus, routines and habits. It talks first, uses the lights as cues, and learns the owner's patterns. Every change it suggests waits for the owner's OK. The portals talk to each other through core. The infrastructure comes first, built to grow, because new portals keep coming. An outcome is done when the owner has used it, not when its PRs merged.

## Terms

Use these words everywhere: issues, PRs, docs, prompts and UI. In code, "plugin" and "widget" stay.

- **Silas:** the assistant, the one brain. Its name and voice are owner settings.
- **Portal:** one area of the owner's life, such as the lights, the doorbell or meals. It is a plugin with its widgets, data, actions and portal master.
- **Door:** a way to reach Silas: Telegram, web chat, MCP, the screens.
- **Hub / screen:** the always-on machine running core / any device showing the UI.
- **Portal master:** a portal's charter, in six parts: knows, wants, watches, nudges, may, learns. It isn't a separate AI agent; Silas loads the charters a message or job touches (#142).
- **Automation:** trigger → conditions → actions, run by core with no AI (#109). Portals reach each other only through core: declared events and actions, never imports or another portal's tables (#155).
- **Silas's rules:** standing instructions in Silas's prompt ("from now on…").
- **Nudge:** a cue a portal master starts, with a ladder (Telegram, then a light, then a repeat), quiet hours and a daily budget (#145).
- **Proposal:** a change Silas suggests (an automation, a rule, a goal, a memory). It waits in the inbox for the owner's one-button OK; Silas never changes its own behaviour silently (#148).
- **Memory:** facts Silas keeps long term, per portal, which the owner can see and edit (#150). "Chat memory" is only the last few turns.
- **Daily line / daily summary:** a portal's deterministic line for a day / one row a day with every portal's line (#108).
- **Timeline / catalog:** the shared tables of metrics and events (#105) / each portal's description of its data, with a sensitivity class (#106).

## Hard rules

1. **Never commit** `data/`, `secrets/` or `archive/`, or any personal content: journal entries, weights, meals, medications, photos, tokens, keys, chat IDs. Never print secret values in logs or output. Tests and fixtures use **synthetic data only**.
2. **No user-specific values in code.** No names, pronouns, life details, health details, `C:\Users\Ben` or `America/Chicago`. These come from the owner profile, settings or the data home (ADR-0007): plugins use `ctx.owner()` and `ctx.dayOf()`. `pnpm check` refuses user folders, hard-coded time zones outside tests, and the owner's name in code.
3. **AI caps** are per-home settings (ADR-0023). The defaults are $1 a day, $15 a month, no lifetime cap and $0.50 a day per caller, with a warning at 80%. Only the owner changes a home's caps, in the hub or with `cli ai caps set`. Never raise a default, add a path that raises caps, change a home's caps yourself, or route around them without Benny's explicit OK. Every AI call goes through core's AI service, which reserves against the caps before the call and records it in core's SQLite ledger after (ADR-0008). Tests use a fake AI client. Real verification calls in dev use the dev key (`anthropic.dev-api-key`, with `SILAS_AI_KEY=dev`).
4. **Never commit straight to `main`.** No force pushes, and never skip hooks (`--no-verify`).

## Built for one, ready for two

The app is for one owner now. A second person later should mean packaging, not a rewrite, so every change follows these twelve rules. Each rule says what checks it today. "Review" means nothing automatic does, so the author and the reviewer have to.

1. **One owner per data home.** No user ids, user accounts or tenant keys. A second person gets their own home and core (ADR-0020). _Review._
2. **Nothing personal in code.** Names, accounts, chat ids, URLs, machine names, locations and keys come from settings and encrypted secrets, never from code. Environment variables carry none of them: they only say how core runs, and where things are on this machine (the data home, another tool's folder). _`pnpm check` refuses Windows user folders, time zones outside tests and, when the checkout has `profile.local.json`, the owner's name (`scripts/check-personal.ts`). CI's gitleaks job refuses committed keys. The rest is review._
3. **Every outside account is a connection,** set up through one path: settings and secrets, with a `cli` command. _Review. Today the path is `cli secrets set <id>.<name>` or the plugin's own sign-in._
4. **Setup steps are commands with a short doc,** not notes. _Review._
5. **An empty data home boots healthy:** every plugin works or asks for its connection, and says which: its state is `ready` or `needs-setup` with the step (#206). _Enforced: `apps/core/test/empty-home.test.ts` runs in `pnpm check`, and in CI on Linux and Windows (#161)._
6. **Plugins don't assume the owner's accounts,** and are switched on per owner. _Each portal has a per-home switch (#201): the hub's Portals page or `cli plugins enable|disable <id>`. Dev-only ones start off. `empty-home.test.ts` runs with a mix. Not assuming accounts is review._
7. **Keys, AI caps, the bot and the relay are per home.** _Review. The caps are a per-home setting (ADR-0023)._
8. **Owner data lives in the home's settings and database:** themes, devices, Silas's rules, goals, automations, nudges, memory and brain data. _Review._
9. **Contracts stay versioned:** `apiVersion`, and aliases for renamed actions and events. _`pnpm check` refuses a plugin whose `apiVersion` isn't the SDK's, and any name without its `<id>.` prefix. The registry resolves event and action aliases (#156, #157)._
10. **One async door to the database:** awaited `ctx.db` calls, `ctx.db.batch` for writes that land together, and `ctx.blobs` (ADR-0020). _`pnpm check` refuses synchronous `.all()`, `.get()`, `.run()` and `.values()` on queries, `ctx.db.transaction(...)` and SQLite drivers under `plugins/` (`scripts/lib/check-plugins.ts`, #72)._
11. **Portals talk through core only:** declared events and actions, never imports or another portal's tables. _`pnpm check` refuses tables without the plugin's prefix, imports of another plugin and unknown `listens` topics; at run time a plugin can emit only its own events, a listener only gets its own events or its `listens`, and chains stop at depth 5 (#156). `pnpm check` refuses unknown `uses` names; at run time `ctx.call` reaches only `uses`, writes need a chain the owner started, and writes and refusals are audited (#157)._
12. **Every portal has a portal master.** The automations, nudges and goals it ships are defaults that start off; the owner turns them on. _Review, until #143._

**Not now:** user accounts, multi-tenant tables, an onboarding UI, an installer, an updater, signing, a store, billing, hosting.

## Workflow

- **Picking work:** planning lives in one GitHub Project, the Silas Portals Project: <https://github.com/users/benburw3ll/projects/1>. Take work only from issues in an approved milestone, in Build order (the N lane first, then the outcomes), as the Project's Roadmap view shows; within an outcome, in the order `docs/ARCHITECTURE.md` ("Roadmap") gives. Draft items are ideas not yet approved, and items whose Status is Needs Benny wait on the owner: neither is work. Each issue says why, what exists today, the scope, what's done and what it depends on. File new work with the templates in `.github/ISSUE_TEMPLATE/`, in the milestone it belongs to, with the labels `area: *`, `adr`, `security`, `later` or `parked`; bugs use the bug template and the `bug` label. Issues are public: no personal details, only "the owner". The `scribe` skill (`.claude/skills/scribe/SKILL.md`) files and places an issue in one step and audits the Project against the issues, the milestones and the Roadmap; `lorekeeper` turns new lore into issues, and `assayer` says where the work really stands before anything new is filed.
- **Every new issue goes into the Project** with Area, Version and Agent set (Build order and Status too when known). The Version follows the milestone title and the labels: no suffix is v1, `(v1.1)` is v1.1, `(later)` or `(parked)` is Later, and the labels `later` (v1.1) and `parked` (Later) push an issue later, never earlier; to move an issue, change its milestone or label (`.claude/skills/scribe/references/outcome-shape.md`, "Versions"). Add it, then set each field from the table below (`gh project field-list 1 --owner benburw3ll --format json` re-reads the ids):

  ```sh
  gh project item-add 1 --owner benburw3ll --url <issue url> --format json --jq .id   # prints the item id
  gh project item-edit --project-id PVT_kwHOBKmb4s4BqjlA --id <item id> --field-id <field id> --single-select-option-id <option id>
  gh project item-edit --project-id PVT_kwHOBKmb4s4BqjlA --id <item id> --field-id PVTF_lAHOBKmb4s4BqjlAzho6O1Q --number <n>   # Build order
  ```

  | Field                    | Field id                         | Options (option id)                                                                                                                                                                                                             |
  | ------------------------ | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | Area                     | `PVTSSF_lAHOBKmb4s4BqjlAzho6PbE` | Design `a7cbc41f`, Security `4e1dbab4`, Silas `4dba7e91`, Portals `68c4d0ba`, Doors `9acc93e0`, Screens `b4f88399`, Operations `a013a93d`, AI cost `eb814628`, CI and tooling `37128253`, Docs and decisions `46c8aeec`         |
  | Version                  | `PVTSSF_lAHOBKmb4s4BqjlAzho6O1M` | v1 `d1cdd4ad`, v1.1 `01745bd9`, Later `3a7e8972`                                                                                                                                                                                |
  | Agent                    | `PVTSSF_lAHOBKmb4s4BqjlAzho6O1U` | Claude `2229b588`, Codex `819650bd`                                                                                                                                                                                             |
  | Status                   | `PVTSSF_lAHOBKmb4s4BqjlAzho6OwE` | Todo `9dd9c4b0`, In Progress `1134ee5e`, Done `0a63b235`, Needs Benny `857b39d5`                                                                                                                                                |
  | Build order (`--number`) | `PVTF_lAHOBKmb4s4BqjlAzho6O1Q`   | The outcome's place in the Roadmap: O1 = 1, N1–N6 = 2–7, O2–O4 = 8–10, O12 = 11, O16 = 12, O18 = 13, O19 = 14, O21 = 15, O22 = 16, O23 = 17, O13 = 18, O14 = 19, O15 = 20, O20 = 21, O5 = 22, O17 = 23, O6 = 24, O7–O11 = 25–29 |

- **One issue, one branch, one PR.** The PR body says `Closes #<n>`.
- **One branch per task.** When other sessions may be active, work in your own git worktree (in Claude Code: `EnterWorktree`, under `.claude/worktrees/`). Never switch branches in the main checkout `C:\Users\Ben\silas-portals` while another session may be using it.
- **One PR per step.** PR titles use Conventional Commits: `type(scope): summary`.
  - Types: `feat`, `fix`, `refactor`, `docs`, `test`, `build`, `ci`, `chore`, `perf`.
  - Scope: the plugin, app or package.
- **Merging:** the repo is public and the ruleset "main: CI must pass" is enforced, so run `gh pr merge <n> --auto --squash --delete-branch` right after opening the PR: GitHub merges it once CI is green. A failing check: fix the cause. Codex never merges; a Codex one-off is merged by Claude after review ("Codex one-offs"). CI runs on GitHub-hosted runners; never set the repo variable `CI_RUNNER` while the repo is public, so no outside pull request runs on the owner's PC. If the repo goes private again, GitHub stops enforcing the ruleset and `--auto` would merge before CI finishes: then wait until the `pnpm check` check on the head commit is `success` (`gh api repos/benburw3ll/silas-portals/commits/<sha>/check-runs`) and merge with `gh pr merge <n> --squash --delete-branch`. Once merged, if you're in the main checkout, run `git switch main; git pull --ff-only`. Benny reviews at the end of each milestone.
- **Before opening a PR:**
  1. Run `pnpm check`, plus the checks for what you touched (see "Verify a change").
  2. Run `git status`, and make sure `git diff --cached --name-only` lists nothing under `data/`, `secrets/` or `archive/`.
- **Significant decisions get an ADR** in `docs/adr/` (copy `0000-template.md`). To change an accepted decision, write a new ADR that supersedes it.

### Codex one-offs

- The label `codex` marks an issue a one-off Codex can do alone; `codex: claimed` means Codex is working on it. Codex branches are `codex/<issue>-<slug>`.
- Claude sessions never take an issue labelled `codex` and never touch a `codex/` branch. The owner moves an issue between Claude and Codex by changing the label and the Agent field; the one other move is Codex claiming a `codex-safe` issue (below).
- Such an issue may carry a "For Codex" section with its scope, files and done criteria, which overrides the rest of the issue; without one, the issue body is the spec. Codex follows it and this file.
- Codex works through the `codex-silas-story-worker` skill (`docs/codex/codex-silas-story-worker/`): its `scripts/pick.mjs` picks one issue over REST, then one worktree, one pull request, no merge, and a report block the owner pastes back to Claude. Only Codex installs it, into its own skills folder (`Copy-Item -Recurse -Force docs\codex\codex-silas-story-worker "$HOME\.codex\skills\"`); Claude never loads it. Claude reviews the finished pull request and merges it by hand on green CI, applies the report's "For Claude to update" with the scribe, turns its trouble log into fixes for the skill, and still never pushes to a `codex/` branch.
- `codex-safe` marks a small, independent, well-specified one-off either agent may take; the Agent stays Claude until one claims it. When the owner runs the Codex worker and no `codex` issue is free, Codex may take a `codex-safe` one: it claims it by adding `codex` and `codex: claimed`, and from then on it is Codex's like any `codex` issue. The picker skips an issue that is In Progress or Needs Benny or already has a branch or PR; Claude's workers skip it once it is labelled `codex`.

## Platform

- **Setup:** Node 26 LTS (`.node-version`) and pnpm 12 (`npm i -g pnpm@12`; Node no longer ships Corepack). Then run `pnpm install` at the repo root. Dependency install scripts are blocked, and versions published less than 3 days ago are refused (`minimumReleaseAge` in `pnpm-workspace.yaml`). Don't add exceptions without saying why in the PR.
- **Gate:** `pnpm check` checks the generated plugin lists, the plugin rules (`scripts/check-plugins.ts`), for personal values in code (`scripts/check-personal.ts`) and for the product's old name (`scripts/check-old-name.ts`, ADR-0018), which it refuses outside history (`docs/adr/0001`–`0018`, `docs/migration/`, `docs/legacy/`) and the code that adopts an old data home. Then it runs format check, lint (type-aware; floating promises are errors), typecheck and tests. Lint (`scripts/lint.ts`) runs ESLint in a few processes with an 8 GB heap each, the plugins four at a time: every tsconfig is a TypeScript program kept in memory, and one process for the whole repo ran out at the eleventh plugin. It must pass before every PR. `pnpm format` fixes formatting.
- **Plugins:** follow the `create-plugin` skill (`.claude/skills/create-plugin/SKILL.md`). Start one with `pnpm new:plugin <id>`; `pnpm check` runs `scripts/check-plugins.ts` on every plugin folder. Run `pnpm gen:plugins` after removing one. Action, event and job names are `<id>.<name>` and are public contracts: renaming one needs an alias. Plugins call Claude only through `ctx.ai`, never the Anthropic SDK directly, so every call is capped and counted. More in `apps/core/README.md` ("Plugins", "AI").
- **Desktop shell** (`apps/desktop`, Windows only; needs rustup and the VS Build Tools C++ workload): `pnpm desktop dev` runs it on the dev home with core from source, `pnpm desktop check` runs rustfmt, clippy and the Rust tests, and `pnpm desktop build` stages a release in `apps/desktop/dist/`. Set `SILAS_HOME` to a test home before running a staged build. Widget places and locks live in core (`/v1/layout`). Rust builds share `CARGO_TARGET_DIR` (default `%LOCALAPPDATA%\cargo-target\silas-portals`) and run at most 8 jobs with no fat LTO (ADR-0010). Details in `apps/desktop/README.md`.
- **Core ops** (`pnpm silas <command>` from the repo root, or `pnpm --filter @silas/core cli <command>`; details in `apps/core/README.md`, "Command line and bundle"):
  - `doctor` checks a data home end to end (read-only, safe while core runs), with the running core's live Telegram poller, or a `getMe` token check when none runs;
  - `secrets set <name>` stores a key or token, reading the value from stdin and printing only the name: core's own (`anthropic.api-key`, `anthropic.dev-api-key`, `telegram.bot-token`) or a plugin's (`hue.bridge`, `whoop.client`); `secrets list` prints names only;
  - `telegram status|enable|disable` shows and switches core's Telegram bot (ADR-0011);
  - `backup now|list|verify|folder` makes, lists and checks the encrypted backups, and shows or sets the backup folder, which is the owner's command (`docs/backups.md`, ADR-0021); `backup restore <snapshot> [--replace]` puts one back with core quit;
  - `recovery-key export|check|import` shows the home's recovery key (on a terminal only, the one command that prints a secret), checks a copy, or puts it back in the keyring; never run `export` from a session;
  - `ai caps` shows the home's AI caps; `ai caps set` changes them, and is the owner's command (hard rule 3);
  - `ai import-ledger <file>...` adds v0.1's AI cost logs to the ledger once; it skips `core:` lines and is safe to run again;
  - `plugins list|enable|disable` shows and switches the portals for the home (a running core restarts itself to apply it);
  - `alerts ...` and `layout list` show and change the rest;
  - `pnpm bundle:core` builds the runnable `apps/core/dist/`.
- **Hooks** (`lefthook.yml`, installed by `pnpm install`, shared by every worktree; run `pnpm install` once in each checkout so they find lefthook):
  - pre-commit: `scripts/guard-staged.ts` refuses anything under `data/`, `secrets/` or `archive/`, `*.key`, `.env*` and `profile.local.json`, plus secret-shaped strings in added lines. It also runs gitleaks when installed (`winget install Gitleaks.Gitleaks`).
  - commit-msg: the first line must be a Conventional Commits header.
  - pre-push: refuses pushes to `main`.

  If a hook blocks you, fix the cause. A deliberately fake secret in a test needs `guard:allow-secret` on its line, or better, assemble it at runtime.

- **Dependencies:** add shared ones to the `catalog:` in `pnpm-workspace.yaml` with an exact version, and reference them as `"catalog:"`. Only add a dependency when it clearly earns its place.
- **TypeScript:** stays on 6.0 until typescript-eslint supports 7. Code runs directly as `.ts` under Node (type stripping), so use only erasable syntax: no `enum`, no `namespace`, no parameter properties. Import local files with their `.ts` extension.
- **Ports:** core binds a free port and writes it to `<home>\core.json`. Don't hard-code core's port. 8767 is WHOOP's OAuth callback (`plugins/whoop`). A plugin's OAuth callback port is declared in its manifest's `callbackPorts`, and core listens on it only while a sign-in waits (`ctx.loopback`, ADR-0016). UDP 5540 (with mDNS on 5353) is the Echo bridge on the home network, open only while the Echo portal is on (ADR-0034); tests bind it and close it in `finally`.
- **Plugin secrets and files:** `ctx.secrets` stores a plugin's secrets as `<id>.<name>`; `ctx.blobs` keeps its images and MP4 clips in `<home>\blobs\<id>\`, which every backup seals too (ADR-0016, ADR-0021).

## Data, secrets and the real machine

- **Dev data:** every dev and test run sets `SILAS_HOME` (normally `<worktree>\.dev-home`, which is gitignored), so it never touches the real data home. Nothing is exported anywhere unless a profile names export folders (ADR-0013).
- **The real data home** is `%LOCALAPPDATA%\SilasPortals`: the database (every plugin's data, the AI ledger, chat memory), its backups, logs, blobs, `core.json` and `claude-limits.json`. Secrets are encrypted in the database, with the master key in Windows Credential Manager (service `SilasPortals`, ADR-0004); `cli secrets list` prints names only. The installed app lives in `%LOCALAPPDATA%\Programs\SilasPortals`.
- **A data home from before the rename** is adopted once (ADR-0018). The shell (`apps/desktop/src-tauri/src/legacy_home.rs`) moves the old default folder to the new one and carries "Start with Windows" over. Core (`apps/core/src/ops/legacy-home.ts`), at start and in the CLI, renames the database and copies the master key to the new Credential Manager entry, proven against a stored secret. The old entry stays as the rollback.
- **The real machine goes through Benny.** Don't change the real data home, the installed app or Credential Manager from a session, and don't restart the installed shell yourself. When a step needs them, give Benny the exact commands to run in his own terminal. The two exceptions below are his standing OK (2026-11-19): he shouldn't have to wonder which build is installed.
- **Installing a build is one line in the owner's terminal:** `& "<stage>\install.cmd"`, where `<stage>` is the folder `pnpm desktop build` staged. It backs up the database, swaps the folders, starts the app and checks it, and swaps back when the new build isn't healthy; `--rollback` puts the previous install back (`docs/install.md`). That terminal has no pnpm, so never hand over a `pnpm` command to run there.
  - **Install it yourself.** A staged build is a step for the session, not something the owner wants to look at: most changes go straight to the installed app. Ask first only for a change big enough that the owner should see it before living with it (a new desktop look, a migration that can't be undone, a portal that starts acting on its own). Otherwise, once a build staged from `main` is ready, the session that staged it runs that line in a tab of the owner's Terminal panel (Claude Code's `run_in_terminal`, never the session's own shell, whose writes to the real home don't land), reads the tab to `Healthy: build <sha> answers`, and tells the owner which build is installed. Check the staged sha against `origin/main` first. Never pass `--force` (it ends the running app) or `--rollback` without asking. If it reports a failure or swaps back, say so with its lines.
  - **Apply the owner's values yourself.** When the owner gives a value in chat for a `cli` command that is theirs to run (a want, a `may`, a nudge switch: `masters set`), run it the same way, with the installed app's own `node.exe` and `core\cli.mjs`. Never `ai caps set`, a secret or `recovery-key export`.
- **The repo root's `data/`, `secrets/` and `archive/`** are gitignored and stay that way; they held v0.1's state and may still exist in the main checkout.
- **Claude's plan limits:** `core\claude-statusline.mjs`, next to the shell's bundled core, is Claude Code's `statusLine` command, and `--save [json]` is its save mode for the desktop app's scheduled task. Both write `<data home>\claude-limits.json`, which the usage plugin reads through `ctx.dataHome` (`plugins/usage/README.md`).

## Start and restart

- **At login:** the shell starts itself, from `Silas Portals` under `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` (its tray's "Start with Windows").
- **Hotkeys:** Win+Shift+W shows or hides every widget; the command bar's keys (Super+Shift+Space unless changed on the hub's Settings page, which says when another app holds them) open the command bar (#504); the finding box's keys (Super+Shift+F unless changed there) capture the Silas Portals windows and open a one-line box that saves a finding (#505).
- **Restart:** the tray's Quit, then start Silas Portals again. The shell restarts core by itself whenever core exits, so a crashed core comes back with every window. A plugin or setting change that says "restart the shell" means this. The tray's "Restart core" restarts only core; the windows stay and reconnect.
- **Start it through Explorer, never as a child of a terminal:** from the Start menu, or from a shell with `explorer.exe "$env:LOCALAPPDATA\Programs\SilasPortals\SilasPortals.exe"`.
  - Don't use `Start-Process` or `& …\SilasPortals.exe` from a Claude session's Terminal panel tab. The shell then runs as a child of that tab, and it ends, taking core with it, when the tab is closed or the session that owns the tab shuts down.
  - Nothing is logged when that happens, so it looks like the shell quit by itself. It happened twice during the 2026-11 cutovers.

## Verify a change

1. `pnpm check` (always).
2. **Core and plugins:** run the change on a dev home with `pnpm dev` or `pnpm desktop dev`. Both use the fake AI client unless told otherwise, and `pnpm dev` the fake Telegram client too (`scripts/dev.ts`, `scripts/desktop.ts`). `cli doctor` on that home should show no ✗. A portal's Telegram side: `pnpm dev:chat` (a terminal chat, no network) or `pnpm dev:bot` (the dev bot), in `docs/testing/telegram-door.md`. A real AI check uses the dev key and costs real (capped) money: one call is enough.
3. **UI:** `pnpm --filter @silas/app e2e` runs the Playwright smoke test against the UI as a dev core serves it (CI runs it too). Core serves the UI to the shell's windows, so a UI change installs as a core-only one (ADR-0027).
4. **Shell:** after changing its window or layout code, run `pnpm desktop check`, the self-test (`pnpm desktop dev --selftest <report.json>`) and `docs/testing/desktop-checklist.md`.
5. **On the real machine:** only Benny, after the PR merges and he installs the new build (see "Data, secrets and the real machine").
