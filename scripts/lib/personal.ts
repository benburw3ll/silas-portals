// Finds personal values in code. The owner's details belong in the owner profile, never in
// source (AGENTS.md hard rule 2, ADR-0007), so the new platform's code may not name a Windows
// user folder, hard-code a time zone outside tests, or contain the owner's name.

export type PersonalKind = 'user-path' | 'time-zone' | 'owner-name'

export interface PersonalFinding {
  file: string
  line: number
  kind: PersonalKind
}

/** The new platform's code. v0.1 (hub/, widgets/, shared/) and the docs are out of scope. */
const SCANNED = /^(apps|packages|plugins|scripts)\//
const CODE = /\.(ts|tsx|js|mjs|cjs|json|css|html|rs|toml|ps1)$/
const TEST = /(^|\/)(test|e2e)\/|\.(test|spec)\.tsx?$/

const USER_PATH = /\b[A-Za-z]:[\\/]{1,2}Users[\\/]{1,2}(?!Public\b)[\w.-]+/i
const TIME_ZONE =
  /\b(?:Africa|America|Antarctica|Asia|Atlantic|Australia|Europe|Indian|Pacific)\/[A-Z][A-Za-z_]+/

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

export function scanFile(
  file: string,
  text: string,
  ownerNames: readonly string[],
): PersonalFinding[] {
  if (!SCANNED.test(file) || !CODE.test(file)) return []
  const isTest = TEST.test(file)
  const names = ownerNames.map((n) => new RegExp(`(?<![\\p{L}])${escape(n)}(?![\\p{L}])`, 'iu'))
  const findings: PersonalFinding[] = []
  text.split('\n').forEach((content, i) => {
    const found = (kind: PersonalKind) => findings.push({ file, line: i + 1, kind })
    if (USER_PATH.test(content)) found('user-path')
    if (!isTest && TIME_ZONE.test(content)) found('time-zone')
    if (names.some((re) => re.test(content))) found('owner-name')
  })
  return findings
}
