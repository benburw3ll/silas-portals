// Builds the AI service from config. The caps are the home's setting (caps.ts) and count core's
// own ledger, the ai_usage table.
import type { Config } from '../config.ts'
import type { Consent } from '../consent/consent.ts'
import type { Db } from '../db/client.ts'
import type { Logger } from '../log.ts'
import type { ProfileStore } from '../profile/store.ts'
import type { SecretStore } from '../secrets/store.ts'
import { Budget } from './budget.ts'
import { CapsStore } from './caps.ts'
import { AI_KEY_SECRETS, anthropicClient } from './client.ts'
import { devResponder, FakeAiClient } from './fake-client.ts'
import { FakeTranscriber } from './fake-transcribe.ts'
import { groqTranscriber } from './transcribe-groq.ts'
import { GROQ_KEY_SECRETS, VoiceStore } from './transcribe.ts'
import { SqliteLedger } from './ledger.ts'
import { AiService } from './service.ts'

export function createAiService(deps: {
  config: Config
  db: Db
  secrets: SecretStore
  profile: ProfileStore
  log: Logger
  /** The owner's consent by class (#112): a portal's request with a class kept from the AI. */
  consent?: Consent
}): AiService {
  const { config, profile, log } = deps
  const caps = new CapsStore(deps.db)
  const client =
    config.aiClient === 'fake'
      ? new FakeAiClient(devResponder)
      : anthropicClient(deps.secrets, AI_KEY_SECRETS[config.aiKey])
  // Voice notes (ADR-0028): off until the owner sets them up; the fake answers in dev and tests.
  const voice = new VoiceStore(deps.db)
  const transcriber =
    config.aiClient === 'fake'
      ? new FakeTranscriber()
      : groqTranscriber(deps.secrets, GROQ_KEY_SECRETS[config.aiKey])
  return new AiService({
    client,
    voice: { settings: () => voice.get(), transcriber: () => transcriber },
    // The caps' days are the owner's.
    budget: new Budget({
      ledger: new SqliteLedger(deps.db),
      log,
      timeZone: () => profile.timeZone(),
      // Read on every reservation, so the owner's change applies to the next call.
      caps: () => caps.get(),
    }),
    owner: () => profile.get(),
    log,
    ...(deps.consent === undefined ? {} : { consent: deps.consent }),
  })
}
