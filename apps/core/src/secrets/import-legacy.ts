// Copies v0.1's static secrets into the encrypted store. Rotating tokens (Ring, WHOOP) are never
// copied with them: they move only at their plugin's cutover (importLegacyWhoopTokens, behind
// --with-whoop-tokens), or both systems would fight over them. The live Telegram bot token is
// copied only when asked (--with-telegram, at the Telegram cutover), so a dev home never holds
// the real bot's token by accident (ADR-0011).
import { readFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { stripBom } from '../legacy/text.ts'
import type { SecretStore } from './store.ts'

const text = (raw: string): string => {
  const value = stripBom(raw).trim()
  if (value === '') throw new Error('empty')
  return value
}
const json = <T>(schema: z.ZodType<T>) => (raw: string): T =>
  schema.parse(JSON.parse(stripBom(raw)))

interface LegacySecret {
  name: string
  file: string
  read: (raw: string) => string
  /** Copied only with `withTelegram`. */
  optIn?: true
}

const botToken = (raw: string): string => json(z.object({ token: z.string().min(1) }))(raw).token

export const LEGACY_SECRETS: readonly LegacySecret[] = [
  { name: 'anthropic.api-key', file: 'anthropic.key', read: text },
  { name: 'anthropic.dev-api-key', file: 'anthropic-dev.key', read: text },
  { name: 'telegram.bot-token', file: 'telegram.json', read: botToken, optIn: true },
  // A separate bot for dev runs, which can poll it without touching the real one.
  { name: 'telegram.dev-bot-token', file: 'telegram-dev.json', read: botToken },
  {
    name: 'hue.bridge',
    file: 'hue.json',
    read: (raw) =>
      JSON.stringify(json(z.object({ bridge: z.string().min(1), username: z.string().min(1) }))(raw)),
  },
  // WHOOP's OAuth client (plugins/whoop reads it as its "client" secret). Its redirect URI isn't
  // copied: the plugin always signs in through core's callback on 8767 (ADR-0016).
  {
    name: 'whoop.client',
    file: 'whoop-config.json',
    read: (raw) =>
      JSON.stringify(
        json(z.object({ client_id: z.string().min(1), client_secret: z.string().min(1) }))(raw),
      ),
  },
]

export type ImportStatus =
  | 'imported'
  | 'exists'
  | 'missing'
  | 'invalid'
  | 'skipped'
  /** Refused: the v0.1 widget that uses this secret isn't stopped. */
  | 'running'

export interface ImportReport {
  name: string
  file: string
  status: ImportStatus
}

/** Reads `<legacyRoot>\secrets\*`; never prints or returns a value, only what happened. */
export async function importLegacySecrets(
  store: SecretStore,
  legacyRoot: string,
  { overwrite = false, withTelegram = false }: { overwrite?: boolean; withTelegram?: boolean } = {},
): Promise<ImportReport[]> {
  const reports: ImportReport[] = []
  for (const s of LEGACY_SECRETS) {
    const report = (status: ImportStatus) => reports.push({ name: s.name, file: s.file, status })
    if (s.optIn === true && !withTelegram) {
      report('skipped')
      continue
    }
    let raw: string
    try {
      raw = await readFile(join(legacyRoot, 'secrets', s.file), 'utf8')
    } catch {
      report('missing')
      continue
    }
    let value: string
    try {
      value = s.read(raw)
    } catch {
      report('invalid')
      continue
    }
    if (!overwrite && (await store.has(s.name))) {
      report('exists')
      continue
    }
    await store.set(s.name, value)
    report('imported')
  }
  return reports
}

const WhoopTokens = z.looseObject({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_at: z.string(),
})

/**
 * WHOOP's cutover (ADR-0004, ADR-0016): moves v0.1's rotating tokens into core and renames v0.1's
 * file to `whoop-tokens.json.migrated`, so only core refreshes them from now on. Refused unless
 * v0.1's WHOOP widget is stopped through its hub (its saved state says so), since that widget's
 * fetch refreshes the same token.
 */
export async function importLegacyWhoopTokens(
  store: SecretStore,
  legacyRoot: string,
  { overwrite = false }: { overwrite?: boolean } = {},
): Promise<ImportReport> {
  const name = 'whoop.tokens'
  const file = 'whoop-tokens.json'
  const report = (status: ImportStatus): ImportReport => ({ name, file, status })

  let stopped: boolean
  try {
    const state = JSON.parse(
      stripBom(await readFile(join(legacyRoot, 'data', 'hub-state.json'), 'utf8')),
    ) as { stopped?: Record<string, unknown> }
    stopped = state.stopped?.whoop === true
  } catch {
    stopped = false
  }
  if (!stopped) return report('running')

  const path = join(legacyRoot, 'secrets', file)
  let raw: string
  try {
    raw = await readFile(path, 'utf8')
  } catch {
    return report('missing')
  }
  let value: string
  try {
    value = JSON.stringify(json(WhoopTokens)(raw))
  } catch {
    return report('invalid')
  }
  if (!overwrite && (await store.has(name))) return report('exists')
  // Through rotate(), so it can't interleave with a refresh core might be running.
  await store.rotate(name, () => Promise.resolve(value))
  await rename(path, `${path}.migrated`)
  return report('imported')
}
