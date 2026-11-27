// The AI service, wired once at start (#1154). Every AI call, core's and a portal's, goes through
// it, which is where the caps are reserved and the ledger is written (ADR-0008, ADR-0023). What
// it is built from (the client, the transcriber, the budget) is in ai/setup.ts. A portal's request
// with a class the owner keeps from the AI is refused there too (#112).
import type { AiService } from '../ai/service.ts'
import { createAiService } from '../ai/setup.ts'
import type { CoreBase } from '../core.ts'
import type { Stores } from './storage.ts'

export function wireAi(
  base: CoreBase,
  stores: Pick<Stores, 'secrets' | 'profile' | 'consent'>,
): AiService {
  const { config, db, log } = base
  const ai = createAiService({
    config,
    db,
    secrets: stores.secrets,
    profile: stores.profile,
    log,
    consent: stores.consent,
  })
  log.info({ client: config.aiClient, key: config.aiKey, ledger: ai.budget.ledgerKind }, 'AI ready')
  return ai
}
