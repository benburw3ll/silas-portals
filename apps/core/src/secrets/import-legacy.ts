// Copies v0.1's static secrets into the encrypted store. Rotating tokens (Ring, WHOOP) are never
// copied here: they move only at their plugin's cutover, or both systems would fight over them.
// The live Telegram bot token is copied only when asked (--with-telegram, at the Telegram
// cutover), so a dev home never holds the real bot's token by accident (ADR-0011).
import { readFile } from 'node:fs/promises'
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
]

export type ImportStatus = 'imported' | 'exists' | 'missing' | 'invalid' | 'skipped'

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
