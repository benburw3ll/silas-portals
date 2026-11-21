// `cli ai caps [set ...]` shows and changes the home's AI caps (ai/caps.ts).
// `cli ai spend [YYYY-MM]` shows a month's spend by caller and feature (read-only).
// `cli ai voice [set ...]` shows and changes the home's voice-note setting (ADR-0028).
// `cli ai import-ledger <file>...`: adds v0.1's AI cost logs to core's ledger, once, so the caps
// keep counting v0.1's spend (ai/legacy-import.ts). Safe while core runs, and to run again.
import { readFile } from 'node:fs/promises'
import { pino } from 'pino'
import { formatUsd } from '../ai/budget.ts'
import { CapsError, CapsStore, type Caps } from '../ai/caps.ts'
import { GROQ_MIN_SECONDS, groqWhisperUsd } from '../ai/pricing.ts'
import { GROQ_KEY_SECRETS, VoiceError, VoiceStore, type VoiceSettings } from '../ai/transcribe.ts'
import { listSecrets } from './secrets.ts'
import { importLegacyLedger, type LedgerImport } from '../ai/legacy-import.ts'
import { SqliteLedger, type FeatureSpend } from '../ai/ledger.ts'
import { dayKey } from '../time.ts'
import type { Config } from '../config.ts'
import { ProfileStore } from '../profile/store.ts'
import { CliError, withDatabase } from './database.ts'

export async function importLedger(
  config: Config,
  files: readonly string[],
): Promise<LedgerImport[]> {
  // Every file is read first, so a wrong path imports nothing.
  const logs = await Promise.all(
    files.map(async (file) => {
      try {
        return { file, text: await readFile(file, 'utf8') }
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code ?? 'unreadable'
        throw new CliError(`Could not read ${file} (${code}), so nothing was imported.`)
      }
    }),
  )
  return await withDatabase(config, async (db) => {
    const profile = await ProfileStore.open(db, pino({ level: 'silent' }))
    return importLegacyLedger(db, logs, profile.timeZone())
  })
}

/** `cli ai spend [YYYY-MM]`: a month's AI spend by caller and feature, the owner's month by default. */
export async function showSpend(
  config: Config,
  month?: string,
  now: Date = new Date(),
): Promise<{ month: string; rows: FeatureSpend[] }> {
  if (month !== undefined && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    throw new CliError(`"${month}" isn't a month: use YYYY-MM.`)
  }
  return await withDatabase(config, async (db) => {
    const profile = await ProfileStore.open(db, pino({ level: 'silent' }))
    const which = month ?? dayKey(now, profile.timeZone()).slice(0, 7)
    return { month: which, rows: await new SqliteLedger(db).byFeature(which) }
  })
}

/** `cli ai spend`'s lines: "core:gratitude  gratitude.prompts   12 calls  $0.0603". */
export function formatSpend({ month, rows }: { month: string; rows: FeatureSpend[] }): string[] {
  if (rows.length === 0) return [`No AI calls in ${month}.`]
  const label = (r: FeatureSpend) => `${r.source}  ${r.feature ?? '(no feature)'}`
  const width = Math.max(...rows.map((r) => label(r).length))
  const total = rows.reduce((sum, r) => sum + r.usd, 0)
  return [
    `AI spend in ${month}: ${formatUsd(total)}`,
    ...rows.map(
      (r) =>
        `  ${label(r).padEnd(width)}  ${String(r.calls).padStart(4)} calls  ${formatUsd(r.usd)}`,
    ),
  ]
}

/** `cli ai caps set` names for the caps' fields. */
const CAP_NAMES: Record<string, keyof Caps> = {
  daily: 'dailyUsd',
  monthly: 'monthlyUsd',
  total: 'totalUsd',
  caller: 'callerDailyUsd',
  warn: 'warnPct',
}

/** `cli ai caps`: the home's AI caps. */
export function showCaps(config: Config): Promise<Caps> {
  return withDatabase(config, (db) => new CapsStore(db).get())
}

/**
 * `cli ai caps set daily=2 monthly=15 total=none caller=0.5 warn=80` (any of them): changes the
 * home's AI caps. A running core uses them for its next call.
 */
export async function setCaps(
  config: Config,
  args: readonly string[],
): Promise<{ before: Caps; after: Caps }> {
  const patch: Record<string, number | null> = {}
  for (const arg of args) {
    const [name = '', value = '', ...extra] = arg.split('=')
    const field = Object.hasOwn(CAP_NAMES, name) ? CAP_NAMES[name] : undefined
    if (field === undefined || extra.length > 0 || value === '') {
      throw new CliError(
        `"${arg}" isn't a cap change: use ${Object.keys(CAP_NAMES).join('|')}=<value>.`,
      )
    }
    if (value === 'none') {
      if (field !== 'totalUsd') throw new CliError('Only the total cap can be "none".')
      patch[field] = null
    } else {
      const n = Number(value.replace(/^\$/, ''))
      if (!Number.isFinite(n)) throw new CliError(`"${arg}": ${value} isn't a number.`)
      patch[field] = n
    }
  }
  return withDatabase(config, async (db) => {
    try {
      return await new CapsStore(db).update(patch)
    } catch (err) {
      if (err instanceof CapsError) throw new CliError(err.message)
      throw err
    }
  })
}

/** What `cli ai voice` shows (ADR-0028): the setting, and whether the transcriber's key is in. */
export interface VoiceView {
  settings: VoiceSettings
  /** The key the setting's transcriber reads, live or dev. */
  keyName: string
  keyStored: boolean
  /** The fake answers (`SILAS_AI_CLIENT=fake`): nothing leaves the hub. */
  fake: boolean
}

/** `cli ai voice set` names for the setting's fields. */
const VOICE_NAMES: Record<string, keyof VoiceSettings> = {
  transcriber: 'transcriber',
  language: 'language',
  'max-seconds': 'maxSeconds',
}

async function keyStored(config: Config, name: string): Promise<boolean> {
  return (await listSecrets(config)).some((s) => s.name === name)
}

/** `cli ai voice`: the home's voice setting and its key. */
export async function showVoice(config: Config): Promise<VoiceView> {
  const settings = await withDatabase(config, (db) => new VoiceStore(db).get())
  const keyName = GROQ_KEY_SECRETS[config.aiKey]
  return {
    settings,
    keyName,
    keyStored: await keyStored(config, keyName),
    fake: config.aiClient === 'fake',
  }
}

/**
 * `cli ai voice set transcriber=groq language=auto max-seconds=120` (any of them). Turning a
 * transcriber on is refused while its key isn't stored, unless the fake answers. The owner's
 * command only: it decides whether audio leaves the hub.
 */
export async function setVoice(
  config: Config,
  args: readonly string[],
): Promise<{ before: VoiceSettings; after: VoiceSettings }> {
  const patch: Record<string, string | number> = {}
  for (const arg of args) {
    const [name = '', value = '', ...extra] = arg.split('=')
    const field = Object.hasOwn(VOICE_NAMES, name) ? VOICE_NAMES[name] : undefined
    if (field === undefined || extra.length > 0 || value === '') {
      throw new CliError(
        `"${arg}" isn't a voice change: use ${Object.keys(VOICE_NAMES).join('|')}=<value>.`,
      )
    }
    patch[field] = field === 'maxSeconds' ? Number(value) : value
  }
  const keyName = GROQ_KEY_SECRETS[config.aiKey]
  if (patch.transcriber === 'groq' && config.aiClient !== 'fake') {
    if (!(await keyStored(config, keyName))) {
      throw new CliError(
        `No "${keyName}" key is stored. Store it first: cli secrets set ${keyName}`,
      )
    }
  }
  return withDatabase(config, async (db) => {
    try {
      return await new VoiceStore(db).update(patch)
    } catch (err) {
      if (err instanceof VoiceError) throw new CliError(err.message)
      throw err
    }
  })
}

/** Who gets the audio, and its price, for the owner. */
export const voiceDestination = (settings: VoiceSettings): string =>
  settings.transcriber === 'groq'
    ? `Voice notes go to Groq (whisper-large-v3-turbo) to become text, at ` +
      `${formatUsd(groqWhisperUsd(60))} a minute (at least ${String(GROQ_MIN_SECONDS)} s a note), ` +
      'counted against the AI caps. Switch on zero data retention in your Groq account.'
    : 'Voice notes are off: nothing is downloaded and no audio leaves the hub.'

/** The setting as lines for the command line, with the steps while it is off. */
export function formatVoice(view: VoiceView): string[] {
  const { settings, keyName, fake } = view
  const on = settings.transcriber !== 'off'
  const lines = [
    `transcriber  ${settings.transcriber}${fake && on ? ' (the fake answers)' : ''}`,
    `language     ${settings.language}`,
    `max-seconds  ${String(settings.maxSeconds)}`,
    `key          ${keyName} ${view.keyStored ? 'stored' : 'not stored'}`,
    '',
    voiceDestination(settings),
  ]
  if (!on) {
    lines.push(
      '',
      'To turn them on (docs/voice-notes.md):',
      `  1. cli secrets set ${keyName}`,
      '  2. cli ai voice set transcriber=groq',
    )
  }
  return lines
}

/** The caps as lines for the command line. */
export function formatCaps(caps: Caps): string[] {
  return [
    `daily    ${formatUsd(caps.dailyUsd)}`,
    `monthly  ${formatUsd(caps.monthlyUsd)}`,
    `total    ${caps.totalUsd === null ? 'none' : formatUsd(caps.totalUsd)}`,
    `caller   ${formatUsd(caps.callerDailyUsd)} a day each`,
    `warn     at ${String(caps.warnPct)}% of the daily or monthly cap`,
  ]
}
