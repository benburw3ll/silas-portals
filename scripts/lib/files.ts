// The files the repo checks walk: tracked ones plus new ones not yet added, so a check before
// committing sees them too.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

export function repoFiles(): string[] {
  return execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\0')
    .filter(Boolean)
}

/** The file's text, or null when it can't be read (deleted but still tracked, say). */
export function readText(file: string): string | null {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return null
  }
}
