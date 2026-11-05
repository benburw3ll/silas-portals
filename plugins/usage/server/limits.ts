// Reading the plan limits the way v0.1's usage widget does (widgets/usage/usage-widget.ps1), so
// the two agree number for number while both run.
import { open, readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { PlanWindow } from '../contract.ts'

export interface Limits {
  fiveHour: PlanWindow | null
  weekly: PlanWindow | null
}

/** v0.1 marks the Claude limits stale after this long. */
export const CLAUDE_STALE_MS = 6 * 3_600_000
/** v0.1 looks at this many of the newest Codex session logs. */
const CODEX_FILES = 10
/** The line v0.1 looks for: a token count with rate limits in it. */
const CODEX_NEEDLE = Buffer.from('"primary":{')

/**
 * Rounds like .NET's Math.Round (and so v0.1): halves go to the even neighbour, so 64.5
 * becomes 64 where Math.round would make it 65.
 */
export function roundHalfEven(x: number, digits = 0): number {
  const f = 10 ** digits
  const v = x * f
  const r = Math.round(v)
  if (Math.abs(v % 1) === 0.5 && r % 2 !== 0) return (r - 1) / f
  return r / f
}

/** A window from what was used and when it resets. A window that has reset is unused. */
function window(usedPercent: number, resetsAt: Date, now: Date): PlanWindow {
  if (Number.isNaN(usedPercent) || Number.isNaN(resetsAt.getTime())) throw new Error('bad window')
  const used = resetsAt < now ? 0 : usedPercent
  const left = roundHalfEven(100 - used)
  return { leftPct: Math.min(100, Math.max(0, left)), resetsAt: resetsAt.toISOString() }
}

const stripBom = (s: string) => (s.charCodeAt(0) === 0xfeff ? s.slice(1) : s)

interface ClaudeFileWindow {
  used_percentage?: unknown
  resets_at?: unknown
}

/** <data home>\claude-limits.json: { five_hour, seven_day } with used_percentage and resets_at (s). */
export async function readClaudeLimits(
  file: string,
  now: Date,
): Promise<Limits & { updatedAt: string | null; stale: boolean }> {
  const none = { fiveHour: null, weekly: null, updatedAt: null, stale: false }
  let text: string
  let mtime: Date
  try {
    ;[text, mtime] = await Promise.all([readFile(file, 'utf8'), stat(file).then((s) => s.mtime)])
  } catch {
    return none
  }
  let o: Record<string, ClaudeFileWindow | null | undefined>
  try {
    o = JSON.parse(stripBom(text)) as typeof o
  } catch {
    return none
  }
  const read = (w: ClaudeFileWindow | null | undefined) => {
    if (!w?.resets_at) return null
    try {
      return window(Number(w.used_percentage), new Date(Number(w.resets_at) * 1000), now)
    } catch {
      return null
    }
  }
  return {
    fiveHour: read(o.five_hour),
    weekly: read(o.seven_day),
    updatedAt: mtime.toISOString(),
    stale: now.getTime() - mtime.getTime() > CLAUDE_STALE_MS,
  }
}

interface CodexWindow {
  used_percent?: unknown
  resets_at?: unknown
  resets_in_seconds?: unknown
}

/**
 * The newest rate limits in Codex's session logs (<sessions>\**\*.jsonl). Like v0.1, it takes
 * the last matching line of the first of the 10 newest files that has one.
 */
export async function readCodexLimits(sessionsDir: string, now: Date): Promise<Limits> {
  let names: string[]
  try {
    names = (await readdir(sessionsDir, { recursive: true })).filter((n) => n.endsWith('.jsonl'))
  } catch {
    return { fiveHour: null, weekly: null }
  }
  const files = await Promise.all(
    names.map(async (n) => {
      const path = join(sessionsDir, n)
      return { path, mtime: (await stat(path)).mtimeMs }
    }),
  )
  files.sort((a, b) => b.mtime - a.mtime)
  for (const { path } of files.slice(0, CODEX_FILES)) {
    const line = await lastLineContaining(path, CODEX_NEEDLE)
    if (line === null) continue
    try {
      const o = JSON.parse(line) as {
        timestamp?: string
        payload?: { rate_limits?: { primary?: CodexWindow; secondary?: CodexWindow } }
      }
      const read = (w: CodexWindow | null | undefined) => {
        if (w === undefined || w === null) return null
        const resetsAt = w.resets_at
          ? new Date(Number(w.resets_at) * 1000)
          : new Date(Date.parse(o.timestamp ?? '') + Number(w.resets_in_seconds) * 1000)
        return window(Number(w.used_percent), resetsAt, now)
      }
      const limits = o.payload?.rate_limits
      return { fiveHour: read(limits?.primary), weekly: read(limits?.secondary) }
    } catch {
      // An unreadable line: try the next file, as v0.1 does.
    }
  }
  return { fiveHour: null, weekly: null }
}

/** The last line of a file containing `needle`, read from the end so big logs stay cheap. */
export async function lastLineContaining(file: string, needle: Buffer): Promise<string | null> {
  const CHUNK = 64 * 1024
  const handle = await open(file, 'r')
  try {
    let end = (await handle.stat()).size
    // Bytes of a line whose start hasn't been read yet.
    let partial = Buffer.alloc(0)
    while (end > 0) {
      const start = Math.max(0, end - CHUNK)
      const chunk = Buffer.alloc(end - start)
      await handle.read(chunk, 0, chunk.length, start)
      let buf = Buffer.concat([chunk, partial])
      // Every line after the first newline is complete; the first may continue earlier.
      let cut = buf.length
      for (let i = buf.lastIndexOf(0x0a, cut - 1); i >= 0; i = buf.lastIndexOf(0x0a, i - 1)) {
        const line = buf.subarray(i + 1, cut)
        if (line.includes(needle)) return line.toString('utf8').trim()
        cut = i
        if (i === 0) break
      }
      buf = buf.subarray(0, cut)
      if (start === 0) return buf.includes(needle) ? buf.toString('utf8').trim() : null
      partial = buf
      end = start
    }
    return null
  } finally {
    await handle.close()
  }
}
