// Copies v0.1's static secrets into the encrypted store. Rotating tokens (Ring, WHOOP) are never
// copied here: they move only at their plugin's cutover, or both systems would fight over them.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { SecretStore } from './store.ts'

/** v0.1's PowerShell wrote some files with a UTF-8 byte order mark. */
const BOM = 0xfeff
const stripBom = (raw: string): string => (raw.charCodeAt(0) === BOM ? raw.slice(1) : raw)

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
}

export const LEGACY_SECRETS: readonly LegacySecret[] = [
  { name: 'anthropic.api-key', file: 'anthropic.key', read: text },
  { name: 'anthropic.dev-api-key', file: 'anthropic-dev.key', read: text },
  {
    name: 'telegram.bot-token',
    file: 'telegram.json',
    read: (raw) => json(z.object({ token: z.string().min(1) }))(raw).token,
  },
  {
    name: 'hue.bridge',
    file: 'hue.json',
    read: (raw) =>
      JSON.stringify(json(z.object({ bridge: z.string().min(1), username: z.string().min(1) }))(raw)),
  },
]

export type ImportStatus = 'imported' | 'exists' | 'missing' | 'invalid'

export interface ImportReport {
  name: string
  file: string
  status: ImportStatus
}

/** Reads `<legacyRoot>\secrets\*`; never prints or returns a value, only what happened. */
export async function importLegacySecrets(
  store: SecretStore,
  legacyRoot: string,
  { overwrite = false }: { overwrite?: boolean } = {},
): Promise<ImportReport[]> {
  const reports: ImportReport[] = []
  for (const s of LEGACY_SECRETS) {
    const report = (status: ImportStatus) => reports.push({ name: s.name, file: s.file, status })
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
