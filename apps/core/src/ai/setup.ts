// Builds the AI service from config. While v0.1 runs beside core (a legacy root is set), its
// ledger is the one the caps count, and core's table keeps a detailed copy of core's own calls.
import type { Config } from '../config.ts'
import type { Db } from '../db/client.ts'
import type { Logger } from '../log.ts'
import type { ProfileStore } from '../profile/store.ts'
import type { SecretStore } from '../secrets/store.ts'
import { Budget } from './budget.ts'
import { AI_KEY_SECRETS, anthropicClient } from './client.ts'
import { FakeAiClient } from './fake-client.ts'
import { LegacyLedger } from './legacy-ledger.ts'
import { mirrored, SqliteLedger } from './ledger.ts'
import { AiService } from './service.ts'

export function createAiService(deps: {
  config: Config
  db: Db
  secrets: SecretStore
  profile: ProfileStore
  log: Logger
}): AiService {
  const { config, profile, log } = deps
  const own = new SqliteLedger(deps.db)
  const ledger =
    config.legacyRoot === null ? own : mirrored(new LegacyLedger(config.legacyRoot, log), own, log)
  const client =
    config.aiClient === 'fake'
      ? new FakeAiClient()
      : anthropicClient(deps.secrets, AI_KEY_SECRETS[config.aiKey])
  return new AiService({
    client,
    // The caps' days are the owner's.
    budget: new Budget({ ledger, log, timeZone: () => profile.timeZone() }),
    owner: () => profile.get(),
    log,
  })
}
