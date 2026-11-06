// `pnpm dev:fixture` (or `node scripts/dev-fixture.ts`): loads the proof of the brain's fixture
// home (#207) into a dev home: two weeks of synthetic data in Meal, Quit That, Weight and
// Gratitude, up to today, with their daily lines. Then `pnpm dev:chat` on the same home can ask
// its question, with the fake AI or once with the dev key (docs/testing/telegram-door.md).
//   SILAS_HOME   the dev home (default <repo>/.dev-fixture-home); never the real one, and only a
//                new home or one a dev core made, with nothing in the fixture's tables
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { QUESTION } from '../apps/core/test/fixtures/brain-home.ts'
import { ConfigError } from '../apps/core/src/config.ts'
import { CliError } from '../apps/core/src/ops/database.ts'
import { devChatEnv } from '../apps/core/src/ops/dev-door.ts'
import { loadFixtureHome } from '../apps/core/test/fixtures/dev-home.ts'

const repo = fileURLToPath(new URL('..', import.meta.url))

try {
  const { config } = devChatEnv(process.env, join(repo, '.dev-fixture-home'))
  const { today, built } = await loadFixtureHome(config)
  console.log(`Loaded the fixture home into ${config.home}.`)
  console.log(
    `Two weeks of synthetic data up to today (${today}), and daily lines for ${String(built.length)} past days.`,
  )
  console.log(`Its question, for pnpm dev:chat with SILAS_HOME set to that folder:\n  ${QUESTION}`)
} catch (err) {
  console.error(err instanceof CliError || err instanceof ConfigError ? err.message : err)
  process.exit(1)
}
