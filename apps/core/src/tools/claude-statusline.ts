// Claude's plan limits (5-hour and weekly), saved to
// <data home>\claude-limits.json. A standalone script that imports only Node, so it costs no core
// startup: Claude Code runs it before every prompt. The bundle ships it as claude-statusline.mjs.
//   node claude-statusline.mjs                Claude Code's statusLine command: reads its status
//                                             JSON on stdin, saves rate_limits, prints one line.
//   node claude-statusline.mjs --save [json]  For the desktop app's scheduled task: saves its
//                                             get_usage result (the argument, or stdin).
// It finds the data home as core does (config.ts): SILAS_HOME, else %LOCALAPPDATA%\SilasPortals.
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

export const LIMITS_FILE = 'claude-limits.json'

/** A window as Claude Code reports it: percent used, and the reset time in Unix seconds. */
interface LimitWindow {
  used_percentage?: number | null
  resets_at?: number | null
}

export interface ClaudeLimits {
  five_hour: LimitWindow | null
  seven_day: LimitWindow | null
  updated_at: string
  source?: 'desktop-app'
}

/** The parts of Claude Code's statusline input this reads. */
interface StatusInput {
  model?: { display_name?: string } | null
  context_window?: { used_percentage?: number | null } | null
  rate_limits?: { five_hour?: LimitWindow | null; seven_day?: LimitWindow | null } | null
}

/** The desktop app's get_usage result, or just its "plan" object. */
interface DesktopPlan {
  status?: string
  windows?: { label?: string; percentUsed?: number | string; resetsAt?: string }[]
}

/** The data home, as core's loadConfig finds it; null when neither variable gives an absolute path. */
export function dataHome(env: Readonly<Record<string, string | undefined>>): string | null {
  const value = (name: string) => {
    const v = env[name]?.trim()
    return v === '' ? undefined : v
  }
  const local = value('LOCALAPPDATA')
  const home =
    value('SILAS_HOME') ?? (local === undefined ? undefined : join(local, 'SilasPortals'))
  return home !== undefined && isAbsolute(home) ? home : null
}

const stripBom = (s: string) => (s.charCodeAt(0) === 0xfeff ? s.slice(1) : s)

function parseObject(raw: string): Record<string, unknown> {
  try {
    const o: unknown = JSON.parse(stripBom(raw))
    return typeof o === 'object' && o !== null ? (o as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/**
 * Through a temporary file and a rename, so a reader never sees half a file. The temporary file
 * is named for this process, so no later run would remove it: a failed write or rename removes it
 * now.
 */
function writeLimits(home: string, limits: ClaudeLimits): void {
  const file = join(home, LIMITS_FILE)
  const tmp = `${file}.${String(process.pid)}.tmp`
  try {
    writeFileSync(tmp, JSON.stringify(limits))
    renameSync(tmp, file)
  } catch (err) {
    try {
      rmSync(tmp, { force: true })
    } catch {
      // The rename's error is the one to report.
    }
    throw err
  }
}

/**
 * Saves the input's rate limits, keeping a window it lacks from the last save, and returns the
 * status line: "Model · ctx 41% · 5h 12% · wk 30%". It never throws: a statusline must print.
 */
export function statusline(raw: string, home: string | null, now = new Date()): string {
  const j = parseObject(raw) as StatusInput
  const rl = j.rate_limits ?? {}
  if (home !== null && (rl.five_hour || rl.seven_day)) {
    const prev = parseObject(readMaybe(join(home, LIMITS_FILE))) as Partial<ClaudeLimits>
    try {
      writeLimits(home, {
        five_hour: rl.five_hour ?? prev.five_hour ?? null,
        seven_day: rl.seven_day ?? prev.seven_day ?? null,
        updated_at: now.toISOString(),
      })
    } catch {
      // A missing data home or a locked file: the line still prints.
    }
  }
  const pct = (w: LimitWindow | null | undefined) =>
    w?.used_percentage == null ? '-' : `${String(Math.round(w.used_percentage))}%`
  const model = j.model?.display_name
  const parts = [model === undefined || model === '' ? 'Claude' : model]
  const ctx = j.context_window?.used_percentage
  if (ctx != null) parts.push(`ctx ${String(Math.round(ctx))}%`)
  if (rl.five_hour || rl.seven_day) parts.push(`5h ${pct(rl.five_hour)}`, `wk ${pct(rl.seven_day)}`)
  return parts.join(' · ')
}

function readMaybe(file: string): string {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

/** Saves the desktop app's get_usage plan limits; throws when the app had none to give. */
export function saveDesktopUsage(raw: string, home: string, now = new Date()): ClaudeLimits {
  const j = JSON.parse(stripBom(raw)) as { plan?: DesktopPlan } & DesktopPlan
  const plan = j.plan ?? j
  if (plan.status !== 'ok') {
    throw new Error(`plan limits not available: ${plan.status ?? 'unknown'}`)
  }
  const win = (re: RegExp): LimitWindow | null => {
    const w = (plan.windows ?? []).find((w) => re.test(w.label ?? ''))
    return w === undefined
      ? null
      : {
          used_percentage: Number(w.percentUsed),
          resets_at: Math.floor(Date.parse(w.resetsAt ?? '') / 1000),
        }
  }
  const limits: ClaudeLimits = {
    five_hour: win(/5-hour/i),
    seven_day: win(/weekly.*all models/i) ?? win(/weekly/i),
    updated_at: now.toISOString(),
    source: 'desktop-app',
  }
  writeLimits(home, limits)
  return limits
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const c of process.stdin) chunks.push(c as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}

async function main(args: readonly string[]): Promise<number> {
  const home = dataHome(process.env)
  if (args[0] !== '--save') {
    console.log(statusline(await readStdin(), home))
    return 0
  }
  if (home === null) {
    console.error('Set SILAS_HOME (or LOCALAPPDATA) to choose the data home.')
    return 1
  }
  try {
    console.log(JSON.stringify(saveDesktopUsage(args[1] ?? (await readStdin()), home)))
    return 0
  } catch (err) {
    console.error((err as Error).message)
    return 1
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2))
