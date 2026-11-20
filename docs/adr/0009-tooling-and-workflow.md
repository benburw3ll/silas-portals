# 0009. Tooling, quality gates and the branch/PR workflow

- Status: Accepted; "One PR per step" superseded by [0042](0042-one-pr-per-batch.md)
- Date: 2026-11-01
- Deciders: Benny

> **Since ADR-0042 (2026-11-19):** one PR carries a batch of issues, with one commit per issue and no size line. The rest of the workflow stands.

> **Since M8 (2026-11-05):** v0.1 is deleted, so its separate npm installs, its lint and format exclusions, its Windows syntax job in CI and its verify-from-the-main-checkout rule no longer apply. The rest stands.

## Context

Until now there were no types, tests, lint, formatting or CI. Several Claude sessions committed straight to `main` in one checkout at the same time. The GitHub repository is private on the Free plan, which does not enforce branch protection on private repositories.

## Decision

**Toolchain**

- **Package manager:** pnpm 12 workspaces (`apps/*`, `packages/*`, `plugins/*`), with a version catalog that pins every shared dependency exactly. Since Node 25 ships without Corepack, install pnpm with `npm i -g pnpm@12`. Dependency install scripts are blocked by default, and `minimumReleaseAge` refuses any version published less than 3 days ago, so a freshly compromised release can't enter the lockfile. The legacy `hub/` and `widgets/ring/` keep their own npm installs, outside the workspace.
- **Node:** Node 26 LTS, recorded in `.node-version`; engines `>=26.13 <27`.
- **TypeScript:** 6.0, the last JavaScript-based compiler, because typescript-eslint does not support TypeScript 7 yet. Strict, plus `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax` and `erasableSyntaxOnly`. That lets Node run `.ts` directly in development (`node --watch`), with no transpiler. Shared configs live in `packages/tsconfig`.
- **Lint and format:**
  - ESLint flat config with typescript-eslint `strictTypeChecked`. Floating promises are errors.
  - Prettier for formatting.
  - Legacy folders are excluded.
- **Tests:**
  - Vitest for core and packages.
  - React Testing Library and 2–3 Playwright smoke tests for the UI.
  - `clippy -D warnings` and unit tests for Rust's pure logic.
  - A written desktop checklist for what can't be automated (z-order, Alt+Tab, DPI).
  - Tests never call the real Claude API and never use real personal data.
- **`pnpm check`** runs format, lint, typecheck and tests. It is the gate for every PR.

**Hooks and CI**

- **lefthook hooks:**
  - pre-commit: gitleaks on staged changes, plus `scripts/guard-paths.mjs`, which refuses anything under `data/`, `secrets/` or `archive/`;
  - commit-msg: a Conventional Commits format check;
  - pre-push: refuses pushes to `main`.

  Hooks are never skipped (`--no-verify` is off-limits).

- **CI (GitHub Actions):**
  - On Ubuntu: `pnpm check` and gitleaks.
  - On Windows, only when relevant paths change: the legacy syntax checks and later the Tauri build. Windows minutes cost more, and private repos get 2,000 free minutes a month.
  - Dependabot runs monthly, with grouped updates.

**Workflow**

- One branch per task. Sessions that may overlap work in their own git worktree.
- Legacy fixes are verified from the main checkout (ADR-0002).
- One PR per step, titled in Conventional Commits form (`feat(usage): …`, `fix(v0.1): …`), and squash-merged.
- The agent merges once checks pass. The owner reviews at the end of each milestone.
- With no server-side protection, the hooks and this workflow are the protection.

**Releases and licensing**

- SemVer tags, starting at `v0.1.0` for the legacy state. The changelog is generated with git-cliff at release.
- Licensing: proprietary (`LICENSE`). Before anything ships, a licence inventory in CI rejects GPL and nonfree code in shipped bundles. That is why `ffmpeg-for-homebridge` is dropped and Ring live view moves to WebRTC.

## Consequences

- Every change goes through the same gate, and parallel sessions stop colliding.
- Strictness costs some speed when writing code and pays it back in fewer runtime surprises.
- If enforced protection becomes necessary (more contributors), GitHub Pro at $4 a month enables rulesets.

## Alternatives considered

- **Biome instead of ESLint and Prettier:** faster and one tool, but weaker type-aware rules such as floating promises.
- **Turborepo or Nx:** not needed at this size; pnpm's recursive scripts are enough.
- **Storybook:** a `/gallery` route in the UI covers it.
- **commitlint:** a small regex hook covers it.
