// Finds personal values in code and docs. The owner's details belong in the owner profile, never
// in source (AGENTS.md hard rule 2, ADR-0007), so the new platform's code may not name a Windows
// user folder, hard-code a time zone outside tests, stamp a fixture with an offset of the owner's
// kind, or contain the owner's name; the docs (README.md, AGENTS.md, docs/, the skills and the
// READMEs beside the code) may not either, and may not use the few words the owner keeps out of
// them (#791). A finding names the file, the line and the kind, never the value.
import { createHash } from 'node:crypto'

export type PersonalKind = 'user-path' | 'time-zone' | 'utc-offset' | 'owner-name' | 'listed-word'

export interface PersonalFinding {
  file: string
  line: number
  kind: PersonalKind
}

/** The code. */
const SCANNED = /^(apps|packages|plugins|scripts)\//
const CODE = /\.(ts|tsx|js|mjs|cjs|json|css|html|rs|toml|ps1)$/
const TEST = /(^|\/)(test|e2e)\/|\.(test|spec)\.tsx?$/
/**
 * The docs (#791): the root pages, docs/, the skills and the Markdown beside the code. LICENSE
 * is not Markdown and stays out: it names the owner by design.
 */
const DOCS =
  /^(README\.md|AGENTS\.md|docs\/.+\.md|\.claude\/skills\/.+\.md|(apps|packages|plugins|scripts)\/.+\.md)$/
/** An ADR's "Deciders" line names the owner by design (the owner's call, 2026-11-20). */
const ADR = /^docs\/adr\/.+\.md$/
const DECIDERS = '- Deciders:'

const USER_PATH = /\b[A-Za-z]:[\\/]{1,2}Users[\\/]{1,2}(?!Public\b)[\w.-]+/i
const TIME_ZONE =
  /\b(?:Africa|America|Antarctica|Asia|Atlantic|Australia|Europe|Indian|Pacific)\/[A-Z][A-Za-z_]+/
/**
 * A date-time stamp whose offset is of the owner's kind: the US bands, -04:00 to -10:00, with
 * or without the colon. A fixture uses Z or an offset outside them (#790); a bare time range
 * such as 22:00-07:00 (quiet hours) is not a stamp.
 */
const UTC_OFFSET = /\dT\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?-(?:0[4-9]|10):?00\b/
/**
 * The owner's name as a whole word, except as the Project's "Needs <name>" status, which the
 * docs and the skills name by design (the owner's call, 2026-11-20).
 */
const nameWord = (name: string) =>
  new RegExp(`(?<![\\p{L}])(?<!Needs )${escape(name)}(?![\\p{L}])`, 'iu')

/**
 * Words that never appear in the docs (#791). The list holds their hashes, so the words are
 * written nowhere in the repo: `listedWordHash(word)` makes an entry (node -e, from a terminal).
 * The first entry is the tests' own invented word.
 */
const LISTED_SALT = 'silas-personal'
export const listedWordHash = (word: string): string =>
  createHash('sha256').update(`${LISTED_SALT}:${word.toLowerCase()}`).digest('hex')
const LISTED_WORDS: ReadonlySet<string> = new Set([
  '8b873e4fda973603c911a9ee63693a06e1ab18dd3af37a364ec6933034837fac',
  '5edbf54a7af84c132e1158320697f6414c30c21bba365c0281a50d2772d0f48b',
])
const WORD = /\p{L}+/gu

/** The words of the owner's name from profile.local.json, long enough to search for. */
export function ownerNameWords(profileJson: string | null): string[] {
  if (profileJson === null) return []
  const text = profileJson.charCodeAt(0) === 0xfeff ? profileJson.slice(1) : profileJson
  let name: unknown
  try {
    name = (JSON.parse(text) as { name?: unknown }).name
  } catch {
    return []
  }
  if (typeof name !== 'string') return []
  return name.split(/\s+/).filter((w) => /^[\p{L}'-]{3,}$/u.test(w))
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Whether the scan reads this file at all: the code, or the docs. */
export function isScanned(file: string): boolean {
  return (SCANNED.test(file) && CODE.test(file)) || DOCS.test(file)
}

export function scanFile(
  file: string,
  text: string,
  ownerNames: readonly string[],
): PersonalFinding[] {
  const doc = DOCS.test(file)
  if (!doc && !(SCANNED.test(file) && CODE.test(file))) return []
  const isTest = !doc && TEST.test(file)
  const deciders = ADR.test(file)
  const names = ownerNames.map(nameWord)
  const findings: PersonalFinding[] = []
  text.split('\n').forEach((content, i) => {
    const found = (kind: PersonalKind) => findings.push({ file, line: i + 1, kind })
    if (USER_PATH.test(content)) found('user-path')
    if (!isTest && TIME_ZONE.test(content)) found('time-zone')
    if (UTC_OFFSET.test(content)) found('utc-offset')
    if (!(deciders && content.startsWith(DECIDERS)) && names.some((re) => re.test(content))) {
      found('owner-name')
    }
    if (doc && (content.match(WORD) ?? []).some((w) => LISTED_WORDS.has(listedWordHash(w)))) {
      found('listed-word')
    }
  })
  return findings
}
