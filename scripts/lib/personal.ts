// Finds personal values in code and docs. The owner's details belong in the owner profile, never
// in source (AGENTS.md hard rule 2, ADR-0007), so the code (the new platform, its scripts and the
// skills' scripts) may not name a user folder, hard-code a time zone
// outside tests, stamp a fixture with an offset of the owner's kind, or contain the owner's name;
// every Markdown file may not either, and may not use the few words the owner keeps out of the
// docs (#791). A finding names the file, the line and the kind, never the value.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export type PersonalKind = 'user-path' | 'time-zone' | 'utc-offset' | 'owner-name' | 'listed-word'

export interface PersonalFinding {
  file: string
  line: number
  kind: PersonalKind
}

/**
 * The code: the new platform and its scripts, the migrations, the docs' pages, CI, the root's
 * configs, the skills' scripts and the scribe's facts view. A `.tmpl` file (a new plugin's
 * starting files) counts as the file it becomes.
 */
const SCANNED =
  /^(?:(?:apps|packages|plugins|scripts|docs|\.github|\.claude\/skills)\/|\.claude\/scribe-facts\.mjs$|[^/]+$)/
const CODE = /\.(ts|tsx|js|mjs|cjs|json|css|html|rs|toml|ps1|ya?ml|sql|py|sh|cmd|bat)$/i
const TEST = /(^|\/)(test|e2e)\/|\.(test|spec)\.[cm]?[jt]sx?$/
/**
 * The docs (#791): every Markdown file, anywhere and in any case (the root pages, .github's
 * templates, docs/, the skills, the READMEs beside the code). LICENSE names the owner by design.
 */
const DOCS = /\.(md|mdx|markdown)$/i
const TMPL = /\.tmpl$/i
const LICENSE = /^LICENSE(\.[^/]*)?$/i
/** An ADR's "Deciders" line names the owner by design (the owner's call, 2026-11-20). */
const ADR = /^docs\/adr\/.+\.md$/i
const DECIDERS = '- Deciders:'

/** A Windows user folder, also as Git Bash and WSL spell it (the drive after `/` or `/mnt/`). */
const USER_PATH =
  /(?:\b[A-Za-z]:[\\/]{1,2}|(?<![\w.~-])\/(?:mnt\/)?[A-Za-z]\/)Users[\\/]{1,2}(?!Public\b)[\w.-]+/i
/**
 * An IANA time zone, in any case; the legacy US/, Canada/ and Mexico/ names (listed, so a URL's
 * `en-us/...` is not one); the POSIX-style US ones (standard, hours, daylight) and the fixed
 * `Etc/GMT` offsets.
 */
const TIME_ZONE =
  /\b(?:(?:Africa|America|Antarctica|Asia|Atlantic|Australia|Europe|Indian|Pacific)\/[A-Z][A-Za-z_]+|US\/(?:Alaska|Aleutian|Arizona|Central|East-Indiana|Eastern|Hawaii|Indiana-Starke|Michigan|Mountain|Pacific|Samoa)|Canada\/(?:Atlantic|Central|Eastern|Mountain|Newfoundland|Pacific|Saskatchewan|Yukon)|Mexico\/(?:BajaNorte|BajaSur|General)|[CEMP]ST\d[CEMP]DT|Etc\/GMT[+-]\d{1,2})\b/i
/**
 * A date-time stamp whose offset is of the owner's kind: the US bands, -04 to -10, as -06:00,
 * -0600 or -06. The stamp is `T` with or without seconds, compact (`20260102T080000`), or a space
 * with seconds; git's own date formats put a space before the offset, after the seconds or after
 * the year that follows them. A fixture uses Z or an offset outside them (#790); a bare time range
 * such as 22:00-07:00 (quiet hours), or `2026-01-02 08:00-06:00` without seconds, is not a stamp.
 */
const UTC_OFFSET =
  /\d(?:[Tt]\d{2}:?\d{2}(?::?\d{2}(?:[.,]\d+)?)?| \d{2}:\d{2}:\d{2}(?:[.,]\d+)?)-(?:0[4-9]|10)(?::?00)?(?![\d:])|\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?: \d{4})? -(?:0[4-9]|10):?00(?![\d:])/
/** The owner's name as a whole word, in any case. */
const nameWord = (name: string) => new RegExp(`(?<![\\p{L}])${escape(name)}(?![\\p{L}])`, 'giu')
/**
 * Only the Project's "Needs <name>" status may name the owner, in the docs and the skills (the
 * owner's call, 2026-11-20): `Needs ` exactly, capital N, as a word of its own.
 */
const NEEDS = /(?<![\p{L}])Needs $/u

/**
 * Words that never appear in the docs (#791). The list holds their hashes, so the words are not
 * written out in the repo. That is obfuscation, not secrecy: the salt is public and a short word
 * is found by trying a dictionary, so the list holds only words whose discovery harms no one.
 * `listedWordHash(word)` makes an entry (node -e, from a terminal). The first entry is the tests'
 * own invented word.
 */
const LISTED_SALT = 'silas-personal'
export const listedWordHash = (word: string): string =>
  createHash('sha256').update(`${LISTED_SALT}:${word.toLowerCase()}`).digest('hex')
const LISTED_WORDS: ReadonlySet<string> = new Set([
  '8b873e4fda973603c911a9ee63693a06e1ab18dd3af37a364ec6933034837fac',
  '5edbf54a7af84c132e1158320697f6414c30c21bba365c0281a50d2772d0f48b',
])
const WORD = /\p{L}+/gu

/** A name's words long enough to search for. */
function nameWords(name: unknown): string[] {
  if (typeof name !== 'string') return []
  return name.split(/\s+/).filter((w) => /^[\p{L}'-]{3,}$/u.test(w))
}

/** The words of the owner's name from profile.local.json, long enough to search for. */
export function ownerNameWords(profileJson: string | null): string[] {
  if (profileJson === null) return []
  const text = profileJson.charCodeAt(0) === 0xfeff ? profileJson.slice(1) : profileJson
  try {
    return nameWords((JSON.parse(text) as { name?: unknown }).name)
  } catch {
    return []
  }
}

/** Where the owner's name comes from; injected, so the tests use an invented one. */
export interface OwnerNameSource {
  /** `git rev-parse --git-common-dir`, absolute: a worktree shares the main checkout's. */
  gitCommonDir: () => string | null
  readFile: (path: string) => string | null
  /** `git config user.name`. */
  gitUserName: () => string | null
}

/**
 * The owner's name words: from profile.local.json in the main checkout's root (the parent of
 * git's common dir, so a worktree finds it too) or, when it has no name, from git's user.name.
 * CI usually has neither, so there the check is off. The name is only searched for, never printed.
 */
export function ownerNamesFrom(source: OwnerNameSource): string[] {
  const common = source.gitCommonDir()
  const profile =
    common === null ? null : source.readFile(join(dirname(common), 'profile.local.json'))
  const words = ownerNameWords(profile)
  return words.length > 0 ? words : nameWords(source.gitUserName())
}

const gitLine = (...args: string[]): string | null => {
  try {
    const out = execFileSync('git', args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    return out === '' ? null : out
  } catch {
    return null
  }
}

/** The owner's name words on this machine (`ownerNamesFrom` with git and the file system). */
export const localOwnerNames = (): string[] =>
  ownerNamesFrom({
    gitCommonDir: () => gitLine('rev-parse', '--path-format=absolute', '--git-common-dir'),
    readFile: (path) => {
      try {
        return decodeText(readFileSync(path))
      } catch {
        return null
      }
    },
    gitUserName: () => gitLine('config', 'user.name'),
  })

/** The line a check prints when it has no name to look for. Never the name itself. */
export const noOwnerName = (check: string) => `${check}: no owner name found; the name check is off`

/**
 * A file's text, decoded by its byte-order mark (UTF-8, UTF-16 LE or BE), or null when it has
 * none and holds a NUL: UTF-16 without a mark, or not text. The caller fails on null, never skips.
 */
export function decodeText(bytes: Uint8Array): string | null {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  try {
    if (b[0] === 0xff && b[1] === 0xfe) return noNul(b.subarray(2).toString('utf16le'))
    if (b[0] === 0xfe && b[1] === 0xff) {
      return noNul(Buffer.from(b.subarray(2)).swap16().toString('utf16le'))
    }
  } catch {
    return null // an odd byte count: not UTF-16 after all
  }
  const text = (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? b.subarray(3) : b).toString(
    'utf8',
  )
  return noNul(text)
}

/** UTF-32 or binary still holds NULs once decoded: refused, never scanned as if it were text. */
const noNul = (text: string): string | null => (text.includes('\0') ? null : text)

/** What a reader prints for a file it could not scan. */
export const UNREADABLE = 'unreadable or UTF-16'

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const isCode = (file: string) => SCANNED.test(file) && CODE.test(file.replace(TMPL, ''))
const isDoc = (file: string) => DOCS.test(file.replace(TMPL, '')) && !LICENSE.test(file)

/** Whether the scan reads this file at all: the code, or the docs. */
export function isScanned(file: string): boolean {
  return isCode(file) || isDoc(file)
}

/** Whether the line names the owner other than as the Project's "Needs <name>" status. */
function namesOwner(content: string, names: readonly RegExp[]): boolean {
  return names.some((re) =>
    [...content.matchAll(re)].some((m) => !NEEDS.test(content.slice(0, m.index))),
  )
}

export function scanFile(
  file: string,
  text: string,
  ownerNames: readonly string[],
): PersonalFinding[] {
  const doc = isDoc(file)
  if (!doc && !isCode(file)) return []
  const isTest = !doc && TEST.test(file.replace(TMPL, ''))
  const deciders = ADR.test(file)
  const names = ownerNames.map(nameWord)
  const findings: PersonalFinding[] = []
  text.split('\n').forEach((content, i) => {
    const found = (kind: PersonalKind) => findings.push({ file, line: i + 1, kind })
    if (USER_PATH.test(content)) found('user-path')
    if (!isTest && TIME_ZONE.test(content)) found('time-zone')
    if (UTC_OFFSET.test(content)) found('utc-offset')
    if (!(deciders && content.startsWith(DECIDERS)) && namesOwner(content, names)) {
      found('owner-name')
    }
    if (doc && (content.match(WORD) ?? []).some((w) => LISTED_WORDS.has(listedWordHash(w)))) {
      found('listed-word')
    }
  })
  return findings
}
