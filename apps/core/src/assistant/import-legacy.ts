// Brings v0.1's bot settings (data\hub\bot.json, written by hub/rules.mjs) into the assistant:
// the owner's rules, the tools switched off and the limits. It runs once by itself, on the first
// start with a legacy root while nothing is saved, and again with `cli assistant import-legacy
// --overwrite` for the final copy at the Telegram cutover. v0.1's alerts stay in v0.1 (M5), and
// the owner's name comes from the profile, so neither is brought over.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { LEGACY_PLUGIN } from '../legacy/bridge.ts'
import { parseJsonOrUndefined, stripBom } from '../legacy/text.ts'
import type { Logger } from '../log.ts'
import { RULES_ACTION } from './prompt.ts'
import type { AssistantStore } from './store.ts'

export type AssistantImport = 'imported' | 'already-saved' | 'missing' | 'invalid'

/** v0.1's rule sources, in core's words. */
const FROM: Readonly<Record<string, string>> = {
  default: 'default',
  panel: 'hub',
  telegram: 'chat',
}

const obj = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {}

/** The bot.json file under a legacy root. */
export const legacyBotFile = (legacyRoot: string): string =>
  join(legacyRoot, 'data', 'hub', 'bot.json')

export async function importAssistantSettings(
  store: AssistantStore,
  legacyRoot: string,
  log: Logger,
  { overwrite = false }: { overwrite?: boolean } = {},
): Promise<AssistantImport> {
  if (store.updatedAt !== null && !overwrite) return 'already-saved'
  const file = legacyBotFile(legacyRoot)
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 'missing'
    throw err
  }
  const parsed = parseJsonOrUndefined(stripBom(raw))
  if (parsed === undefined || Object.keys(obj(parsed)).length === 0) {
    log.warn({ file }, 'v0.1’s bot settings are not valid JSON, so they were not imported')
    return 'invalid'
  }
  const v = obj(parsed)
  const limits = obj(v.limits)
  // Core's own fields (model, areas, about-me) stay as they are; v0.1's replace the rest.
  await store.replace({
    ...store.get(),
    rules: (Array.isArray(v.rules) ? v.rules : []).map((r) => {
      const rule = obj(r)
      return { ...rule, from: FROM[String(rule.from)] ?? 'hub' }
    }),
    tools: Object.fromEntries(
      Object.entries(obj(v.tools))
        .filter(([, on]) => on === false)
        .map(([k]) => [k === 'bot_rules' ? RULES_ACTION : `${LEGACY_PLUGIN}.${k}`, false as const]),
    ),
    limits: { asksPerDay: limits.asks_per_day, memoryTurns: limits.memory_turns },
  })
  const s = store.get()
  // Counts only: rules are the owner's words.
  log.info(
    { rules: s.rules.length, toolsOff: Object.keys(s.tools).length },
    'assistant settings imported from v0.1',
  )
  return 'imported'
}
