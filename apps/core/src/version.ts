import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import pkg from '../package.json' with { type: 'json' }

/** The core's own version (package.json). */
export const APP_VERSION: string = pkg.version

/**
 * The version of the HTTP API and plugin contract. The shell and plugins check it at startup;
 * bump it on any breaking change to /v1 or the plugin SDK.
 */
export const API_VERSION = 1

/**
 * Which build this is (#191). `pnpm bundle:core` writes it to `build.json` beside the bundle
 * (scripts/lib/build-stamp.ts), so a staged or installed folder says what it holds without being
 * started. A run from source has no such file and is "dev".
 */
export interface BuildInfo {
  /**
   * What to show and compare: the commit's first 10 characters ("1a2b3c4d5e"), with "-dirty"
   * after them when the tree had uncommitted changes, "unknown" when git couldn't be read at
   * build time, or "dev".
   */
  id: string
  /** The commit's first 10 characters; null for "unknown" and "dev". */
  commit: string | null
  /** When that commit was made (ISO 8601, UTC). */
  commitTime: string | null
  /** Whether `git status --porcelain` printed anything at build time; null when not known. */
  dirty: boolean | null
  /** When the bundle was built (ISO 8601, UTC); null for "dev". */
  builtAt: string | null
}

/** The stamp's file name, beside core.mjs and cli.mjs. */
export const BUILD_FILE = 'build.json'

/** The id of a build whose stamp can't be read, or that git couldn't name when it was built. */
export const UNKNOWN_BUILD_ID = 'unknown'

/** A run from source. It never counts as a new build (build-start.ts). */
export const DEV_BUILD: BuildInfo = Object.freeze({
  id: 'dev',
  commit: null,
  commitTime: null,
  dirty: null,
  builtAt: null,
})

const text = (value: unknown): string | null =>
  typeof value === 'string' && value !== '' ? value : null

/**
 * The build whose code is in `dir`: its stamp, "dev" when there is none, and "unknown" when the
 * stamp can't be read. It never throws and never runs git.
 */
export function readBuild(dir: string): BuildInfo {
  const file = join(dir, BUILD_FILE)
  if (!existsSync(file)) return DEV_BUILD
  const unknown: BuildInfo = { ...DEV_BUILD, id: UNKNOWN_BUILD_ID }
  try {
    const stamp: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof stamp !== 'object' || stamp === null) return unknown
    const { id, commit, commitTime, dirty, builtAt } = stamp as Record<string, unknown>
    const named = text(id)
    return {
      // Only a run from source is "dev", whatever a stamp says.
      id: named === null || named === DEV_BUILD.id ? unknown.id : named,
      commit: text(commit),
      commitTime: text(commitTime),
      dirty: typeof dirty === 'boolean' ? dirty : null,
      builtAt: text(builtAt),
    }
  } catch {
    return unknown
  }
}

/**
 * Whether two builds hold the same code. A clean commit is one build however often it is staged;
 * a dirty or unknown one is the same only as itself (the same build time).
 */
export function sameBuild(
  a: Pick<BuildInfo, 'id' | 'dirty' | 'builtAt'>,
  b: Pick<BuildInfo, 'id' | 'dirty' | 'builtAt'>,
): boolean {
  return a.id === b.id && ((a.dirty === false && b.dirty === false) || a.builtAt === b.builtAt)
}

/** The build this process runs, read once from beside its own code. */
export const BUILD: BuildInfo = readBuild(dirname(fileURLToPath(import.meta.url)))
