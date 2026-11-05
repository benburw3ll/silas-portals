// Builds the AI service from config. The caps count core's own ledger, the ai_usage table.
import type { Config } from '../config.ts'
import type { Db } from '../db/client.ts'
import type { Logger } from '../log.ts'
import type { ProfileStore } from '../profile/store.ts'
import type { SecretStore } from '../secrets/store.ts'
import { Budget } from './budget.ts'
import { AI_KEY_SECRETS, anthropicClient } from './client.ts'
import { FakeAiClient } from './fake-client.ts'
import { SqliteLedger } from './ledger.ts'
import { AiService } from './service.ts'

export function createAiService(deps: {
  config: Config
  db: Db
  secrets: SecretStore
  profile: ProfileStore
  log: Logger
}): AiService {
  const { config, profile, log } = deps
  const client =
    config.aiClient === 'fake'
      ? new FakeAiClient()
      : anthropicClient(deps.secrets, AI_KEY_SECRETS[config.aiKey])
  return new AiService({
    client,
    // The caps' days are the owner's.
    budget: new Budget({
      ledger: new SqliteLedger(deps.db),
      log,
      timeZone: () => profile.timeZone(),
    }),
    owner: () => profile.get(),
    log,
  })
}
