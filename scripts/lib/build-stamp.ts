// The build stamp (#191): which commit a bundle was built from. scripts/bundle-core.ts writes it
// beside the bundle as build.json, and core reads it at start (apps/core/src/version.ts), so a
// staged or installed folder says what it holds without being started.
import { execFileSync } from 'node:child_process'

/** The stamp's file name, beside core.mjs and cli.mjs. */
export const BUILD_FILE = 'build.json'

export interface BuildStamp {
  /** The short commit, with "-dirty" after it for a dirty tree; "unknown" when git can't say. */
  id: string
  /** The short commit; null when git couldn't be read. */
  commit: string | null
  /** When that commit was made (ISO 8601, UTC). */
  commitTime: string | null
  /** Whether `git status --porcelain` printed anything; null when git couldn't be read. */
  dirty: boolean | null
  /** When the bundle was built (ISO 8601, UTC). */
  builtAt: string
}

/** Runs git with these arguments and returns what it printed; throws when it can't. */
export type Git = (args: string[]) => string

export const gitIn =
  (repo: string): Git =>
  (args) =>
    execFileSync('git', args, {
      cwd: repo,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 30_000,
    })

/**
 * The stamp for a build made now. Git is asked here, at build time, and never at run time. A
 * build without git (no git, or not a checkout) still works: its stamp says "unknown".
 */
export function buildStamp(git: Git, now = new Date()): BuildStamp {
  const builtAt = now.toISOString()
  try {
    const commit = git(['rev-parse', '--short', 'HEAD']).trim()
    const seconds = Number(git(['log', '-1', '--format=%ct']).trim())
    const dirty = git(['status', '--porcelain']).trim() !== ''
    if (!/^[0-9a-f]{4,40}$/.test(commit) || !Number.isInteger(seconds) || seconds <= 0) {
      throw new Error('git answered, but not with a commit')
    }
    return {
      id: dirty ? `${commit}-dirty` : commit,
      commit,
      commitTime: new Date(seconds * 1000).toISOString(),
      dirty,
      builtAt,
    }
  } catch {
    return { id: 'unknown', commit: null, commitTime: null, dirty: null, builtAt }
  }
}
