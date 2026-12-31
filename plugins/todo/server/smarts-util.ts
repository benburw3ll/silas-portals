// Small helpers the smarts share (photo, insights, patterns, notes): text cleaning for Claude's
// replies, owner-day arithmetic and a median. No database, no AI.
import { squash, type AiModel } from '@silas/sdk'

/**
 * To-do's AI calls run on Haiku, the cheapest model: short, structured answers only. The one
 * exception is a photo's list (photo.ts PHOTO_MODEL), which has to read a real room.
 */
export const SMARTS_MODEL: AiModel = 'claude-haiku-5-5'

/**
 * One line, cut to `max` characters with no mark: the SDK's `oneLine` ends a cut text with "…",
 * and a title or a prompt would keep that as text. The cut never splits an emoji in two.
 */
export function cutLine(text: string, max: number): string {
  const line = squash(text)
  if (line.length <= max) return line
  const last = line.charCodeAt(max - 1)
  return line.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max).trimEnd()
}

/** Claude's short lines, cleaned: one line each, empties and repeats dropped, at most `most`. */
export function cleanLines(lines: readonly string[], most: number, max = 200): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of lines) {
    const line = cutLine(raw, max)
    const key = line.toLowerCase()
    if (line === '' || seen.has(key)) continue
    seen.add(key)
    out.push(line)
    if (out.length === most) break
  }
  return out
}

const DAY_MS = 86_400_000

/** Whole days from `from` to `to`, both YYYY-MM-DD. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS)
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1
    ? (sorted[mid] ?? 0)
    : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2
}
