// Copies v0.1's static secrets into the encrypted store. Rotating tokens (Ring, WHOOP) are never
// copied with them: they move only at their plugin's cutover (importLegacyWhoopTokens and
// importLegacyRingToken, behind --with-whoop-tokens and --with-ring-token), or both systems would
// fight over them. Ring's goes back to v0.1 for a rollback (exportLegacyRingToken). The live
// Telegram bot token is copied only when asked (--with-telegram, at the Telegram cutover), so a
// dev home never holds the real bot's token by accident (ADR-0011).
import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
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

/** A rotating token v0.1 keeps in one file, which moves into core at its plugin's cutover. */
interface RotatingToken {
  name: string
  file: string
  /** v0.1's widgets and daemons that refresh it, all of which its hub must have stopped. */
  users: readonly string[]
  /** v0.1's file as the value core stores; throws when it isn't usable. */
  read: (raw: string) => string
}

/** Whether v0.1's hub has every one of `keys` stopped (its saved `data\hub-state.json`). */
async function legacyStopped(legacyRoot: string, keys: readonly string[]): Promise<boolean> {
  try {
    const state = JSON.parse(
      stripBom(await readFile(join(legacyRoot, 'data', 'hub-state.json'), 'utf8')),
    ) as { stopped?: Record<string, unknown> }
    return keys.every((k) => state.stopped?.[k] === true)
  } catch {
    return false
  }
}

/**
 * Moves one rotating token into core and renames v0.1's file to `<file>.migrated`, so only core
 * refreshes it from now on. Refused (`running`) unless v0.1's hub has stopped everything that
 * refreshes it, since both would otherwise rotate the same token.
 */
async function importRotating(
  store: SecretStore,
  legacyRoot: string,
  token: RotatingToken,
  overwrite: boolean,
): Promise<ImportReport> {
  const { name, file } = token
  const report = (status: ImportStatus): ImportReport => ({ name, file, status })
  if (!(await legacyStopped(legacyRoot, token.users))) return report('running')

  const path = join(legacyRoot, 'secrets', file)
  let raw: string
  try {
    raw = await readFile(path, 'utf8')
  } catch {
    return report('missing')
  }
  let value: string
  try {
    value = token.read(raw)
  } catch {
    return report('invalid')
  }
  if (!overwrite && (await store.has(name))) return report('exists')
  // Through rotate(), so it can't interleave with a refresh core might be running.
  await store.rotate(name, () => Promise.resolve(value))
  await rename(path, `${path}.migrated`)
  return report('imported')
}

const WhoopTokens = z.looseObject({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_at: z.string(),
})

/**
 * WHOOP's cutover (ADR-0004, ADR-0016): moves v0.1's rotating tokens into core and renames v0.1's
 * file to `whoop-tokens.json.migrated`. Refused unless v0.1's WHOOP widget is stopped through its
 * hub, since that widget's fetch refreshes the same token.
 */
export function importLegacyWhoopTokens(
  store: SecretStore,
  legacyRoot: string,
  { overwrite = false }: { overwrite?: boolean } = {},
): Promise<ImportReport> {
  return importRotating(
    store,
    legacyRoot,
    {
      name: 'whoop.tokens',
      file: 'whoop-tokens.json',
      users: ['whoop'],
      read: (raw) => JSON.stringify(json(WhoopTokens)(raw)),
    },
    overwrite,
  )
}

/** Core's Ring secret: Ring's refresh token, which Ring replaces as the plugin uses it. */
export const RING_TOKEN_SECRET = 'ring.token'
/** v0.1's file for it, `{ "refreshToken", "updatedAt" }`, under its secrets folder. */
export const RING_TOKEN_FILE = 'ring-token.json'

/** v0.1's ring-token.json, and the value of core's `ring.token`. */
export const RingToken = z.looseObject({
  refreshToken: z.string().min(1),
  updatedAt: z.string().optional(),
})

/**
 * Ring's cutover (ADR-0017): moves v0.1's refresh token into core as `ring.token`, stored as
 * `{"refreshToken","updatedAt"}` with the import's time, and renames v0.1's file to
 * `ring-token.json.migrated`. Refused unless v0.1's hub has stopped both the Ring widget and its
 * server (`ringserver`), which holds the Ring client that rotates the token.
 */
export function importLegacyRingToken(
  store: SecretStore,
  legacyRoot: string,
  { overwrite = false, now = () => new Date() }: { overwrite?: boolean; now?: () => Date } = {},
): Promise<ImportReport> {
  return importRotating(
    store,
    legacyRoot,
    {
      name: RING_TOKEN_SECRET,
      file: RING_TOKEN_FILE,
      users: ['ring', 'ringserver'],
      read: (raw) => {
        const { refreshToken } = json(RingToken)(raw)
        return JSON.stringify({ refreshToken, updatedAt: now().toISOString() })
      },
    },
    overwrite,
  )
}

export type ExportStatus =
  | 'exported'
  /** Refused: core still holds no `ring.token`. */
  | 'missing'
  /** Refused: what core holds has no refresh token. */
  | 'invalid'
  /** Refused: v0.1 already has a token file, which is left alone. */
  | 'exists'
  /** Refused: the Ring plugin is in write mode, so core may be rotating the token. */
  | 'write-mode'

export interface ExportReport {
  name: string
  file: string
  status: ExportStatus
}

/**
 * Ring's rollback: writes core's `ring.token` back to v0.1's `secrets\ring-token.json`, in v0.1's
 * own format, so v0.1's Ring server starts without a new sign-in. Only while `inShadow` (the
 * Ring plugin is back in shadow mode, and the shell was restarted so core holds no Ring client),
 * and never over a token file v0.1 already has (a `.migrated` one is left as it is). Written
 * atomically: a temporary file beside it, then a rename.
 */
export async function exportLegacyRingToken(
  store: SecretStore,
  legacyRoot: string,
  { inShadow, now = () => new Date() }: { inShadow: boolean; now?: () => Date },
): Promise<ExportReport> {
  const report = (status: ExportStatus): ExportReport => ({
    name: RING_TOKEN_SECRET,
    file: RING_TOKEN_FILE,
    status,
  })
  if (!inShadow) return report('write-mode')
  const path = join(legacyRoot, 'secrets', RING_TOKEN_FILE)
  const exists = await stat(path).then(
    () => true,
    () => false,
  )
  if (exists) return report('exists')
  const stored = await store.get(RING_TOKEN_SECRET)
  if (stored === null) return report('missing')
  let token: z.output<typeof RingToken>
  try {
    token = json(RingToken)(stored)
  } catch {
    return report('invalid')
  }
  const body = JSON.stringify({
    refreshToken: token.refreshToken,
    updatedAt: token.updatedAt ?? now().toISOString(),
  })
  const tmp = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(tmp, body, { flag: 'wx' })
    await rename(tmp, path)
  } catch (err) {
    await rm(tmp, { force: true })
    throw err
  }
  return report('exported')
}
