// `cli assistant turns` and `cli assistant turns forget` (ADR-0065): the record of every Silas
// turn, newest first, for the owner or a Claude Code session reading "my Silas chats". It prints
// the owner's words and the answers to the terminal that asked, and nowhere else: no log, no file.
// `forget` is the one way a turn leaves the record.
import { pino } from 'pino'
import {
  HELD_ANSWERS,
  TurnHistory,
  type HeldAnswer,
  type TurnQuery,
  type TurnRow,
} from '../assistant/turns.ts'
import type { Config } from '../config.ts'
import { ProfileStore } from '../profile/store.ts'
import { addDays, clockTime, dayKey, isDayKey } from '../time.ts'
import { CliError, withDatabase } from './database.ts'

const silent = pino({ level: 'silent' })

export const TURNS_USAGE =
  'Usage: assistant turns [--since 7d|<YYYY-MM-DD>] [--chat <id>] [--stop <stop>] [--held <answer>] [--limit 50] [--json]\n' +
  '       assistant turns forget --before <YYYY-MM-DD> | --all'

export interface TurnsArgs {
  /** `7d` (the last 7 days, today too) or a day. */
  since?: string
  chat?: string
  stop?: string
  /** `run`, `cancel`, `saved` or `plan-cancelled` (#1200). */
  held?: HeldAnswer
  limit: number
  json: boolean
}

/** `--flag value` pairs and bare `--flag`s; anything else is a CliError with the usage. */
function flags(rest: readonly string[], bare: readonly string[]): Map<string, string> {
  const out = new Map<string, string>()
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i] ?? ''
    if (!flag.startsWith('--')) throw new CliError(TURNS_USAGE)
    if (bare.includes(flag)) {
      out.set(flag, '')
      continue
    }
    const value = rest[++i]
    if (value === undefined || value.startsWith('--')) throw new CliError(TURNS_USAGE)
    out.set(flag, value)
  }
  return out
}

export function parseTurnsArgs(rest: readonly string[]): TurnsArgs {
  const f = flags(rest, ['--json'])
  const known = ['--since', '--chat', '--stop', '--held', '--limit', '--json']
  if ([...f.keys()].some((k) => !known.includes(k))) throw new CliError(TURNS_USAGE)
  const since = f.get('--since')
  if (since !== undefined && !/^\d{1,4}d$/.test(since) && !isDayKey(since)) {
    throw new CliError(TURNS_USAGE)
  }
  const limit = Number(f.get('--limit') ?? '50')
  if (!Number.isInteger(limit) || limit < 1 || limit > 10_000) throw new CliError(TURNS_USAGE)
  const chat = f.get('--chat')
  const stop = f.get('--stop')
  const held = f.get('--held')
  if (held !== undefined && !(HELD_ANSWERS as readonly string[]).includes(held)) {
    throw new CliError(TURNS_USAGE)
  }
  return {
    ...(held === undefined ? {} : { held: held as HeldAnswer }),
    ...(since === undefined ? {} : { since }),
    ...(chat === undefined ? {} : { chat }),
    ...(stop === undefined ? {} : { stop }),
    limit,
    json: f.has('--json'),
  }
}

/** `forget --before <day>` (that day's turns stay) or `forget --all` (null). */
export function parseForgetArgs(rest: readonly string[]): string | null {
  const f = flags(rest, ['--all'])
  const before = f.get('--before')
  if (f.size !== 1 || (before === undefined) === !f.has('--all')) throw new CliError(TURNS_USAGE)
  if (before !== undefined && !isDayKey(before)) throw new CliError(TURNS_USAGE)
  return before ?? null
}

/** The first day `--since` names, on the owner's calendar today. */
const sinceDay = (since: string, today: string): string =>
  isDayKey(since) ? since : addDays(today, 1 - Number(since.slice(0, -1)))

/** The turns that match, newest first, with the owner's time zone. */
export function listTurns(
  config: Config,
  args: TurnsArgs,
  now = new Date(),
): Promise<{ turns: TurnRow[]; timeZone: string }> {
  return withDatabase(config, async (db) => {
    const timeZone = (await ProfileStore.open(db, silent)).timeZone()
    const q: TurnQuery = {
      limit: args.limit,
      ...(args.since === undefined ? {} : { since: sinceDay(args.since, dayKey(now, timeZone)) }),
      ...(args.chat === undefined ? {} : { chat: args.chat }),
      ...(args.stop === undefined ? {} : { stop: args.stop }),
      ...(args.held === undefined ? {} : { held: args.held }),
    }
    return { turns: await new TurnHistory(db).list(q), timeZone }
  })
}

/** Deletes the turns before `before` (every turn when null), and answers how many. */
export function forgetTurns(config: Config, before: string | null): Promise<number> {
  return withDatabase(config, (db) => new TurnHistory(db).forget(before))
}

/** Each line of a text after the first, indented under its label. */
const indented = (label: string, text: string): string =>
  `  ${label} ${text.replace(/\r?\n/g, '\n      ')}`

/** A turn as `cli assistant turns` prints it: a header line, then the words and what ran. */
export function formatTurn(t: TurnRow, timeZone: string): string[] {
  const d = new Date(t.startedAt)
  const marks = [
    t.started ? 'started' : '',
    t.late ? 'late' : '',
    t.outside ? 'outside' : '',
    t.afterOutside ? 'after-outside' : '',
  ].filter((m) => m !== '')
  const head = [
    `#${String(t.id)}`,
    `${t.day} ${clockTime(d, timeZone, d)}`,
    `${t.channel}/${t.chat}`,
    t.stop,
    t.models.join('>') || 'no-ai',
    `${String(t.rounds)} rounds`,
    `$${t.usd.toFixed(4)}`,
    `${String(t.ms)}ms`,
    ...(t.held === null ? [] : [`${String(t.held.length)} held: ${t.heldAnswer ?? 'waiting'}`]),
    ...marks,
  ]
  const ran = (t.ran ?? []).map((r) =>
    `  ran ${r.tool} ${r.outcome}${r.writes ? ' (writes)' : ''} ${r.gist}`.trimEnd(),
  )
  const held = (t.held ?? []).map((h) =>
    `  held ${h.tool}${h.outside === true ? ' (outside)' : ''} ${h.gist}`.trimEnd(),
  )
  return [
    head.join('  '),
    indented('you:', t.asked),
    indented('silas:', t.answer ?? '(no answer)'),
    ...ran,
    ...held,
  ]
}
