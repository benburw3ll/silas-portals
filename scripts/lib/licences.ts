// The licence check behind scripts/bundle-core.ts (ADR-0009): every third-party package whose
// code ships in core's bundle must carry a permissive licence, or a reviewed exception in
// scripts/licences-allowed.json. GPL, AGPL, LGPL, SSPL, MPL, UNLICENSED, "SEE LICENSE IN ...",
// a missing licence and anything else not known to be permissive all fail.
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/** SPDX ids that only ask for attribution. Anything else needs a reviewed exception. */
const PERMISSIVE = new Set(
  [
    '0BSD',
    'Apache-2.0',
    'BlueOak-1.0.0',
    'BSD-2-Clause',
    'BSD-3-Clause',
    'BSL-1.0',
    'CC0-1.0',
    'ISC',
    'MIT',
    'MIT-0',
    'Python-2.0',
    'Unlicense',
    'Zlib',
  ].map((id) => id.toLowerCase()),
)

export interface PackageInfo {
  name: string
  version: string
  /** The package.json `license` as written (older `license: {type}` and `licenses: [...]` folded in). */
  license: string | undefined
}

export interface Exception {
  /** `<name>@<version>`: a new version needs a new review. */
  package: string
  /** The licence the package declares; the exception lapses if it changes. */
  license: string
  /** Why it is fine to ship. */
  reason: string
}

export interface Problem extends PackageInfo {
  problem: string
}

/**
 * Why `license` can't ship without a reviewed exception, or null when it is permissive. Reads SPDX
 * expressions: `A OR B` needs one side permissive, `A AND B` both, `A WITH <exception>` follows A.
 */
export function licenceProblem(license: string | undefined): string | null {
  const text = license?.trim() ?? ''
  if (text === '') return 'no licence declared'
  if (/^UNLICENSED$/i.test(text)) return 'UNLICENSED (not open source)'
  if (/^SEE LICEN[CS]E IN /i.test(text)) return `custom licence (${text})`
  let ok: boolean
  try {
    ok = permissive(text)
  } catch {
    return `can't read the licence expression "${text}"`
  }
  return ok ? null : `not a permissive licence: ${text}`
}

/** Evaluates an SPDX expression: WITH binds tightest, then AND, then OR. */
function permissive(expression: string): boolean {
  const tokens = expression.match(/[()]|[^\s()]+/g) ?? []
  let i = 0
  const peek = () => tokens[i]?.toUpperCase()
  const or = (): boolean => {
    let ok = and()
    while (peek() === 'OR') {
      i++
      ok = and() || ok
    }
    return ok
  }
  const and = (): boolean => {
    let ok = term()
    while (peek() === 'AND') {
      i++
      ok = term() && ok
    }
    return ok
  }
  const term = (): boolean => {
    const token = tokens[i++]
    if (token === undefined) throw new Error('unexpected end')
    let ok: boolean
    if (token === '(') {
      ok = or()
      if (tokens[i++] !== ')') throw new Error('missing )')
    } else if (token === ')' || ['AND', 'OR', 'WITH'].includes(token.toUpperCase())) {
      throw new Error(`unexpected ${token}`)
    } else {
      ok = PERMISSIVE.has(token.replace(/\+$/, '').toLowerCase())
    }
    if (peek() === 'WITH') {
      i += 2 // an exception only adds permissions
      if (tokens[i - 1] === undefined) throw new Error('missing exception')
    }
    return ok
  }
  const ok = or()
  if (i !== tokens.length) throw new Error('trailing tokens')
  return ok
}

/** The packages that fail the check, minus reviewed exceptions that still match. */
export function checkLicences(packages: Iterable<PackageInfo>, exceptions: Exception[]): Problem[] {
  const problems: Problem[] = []
  for (const p of packages) {
    const problem = licenceProblem(p.license)
    if (problem === null) continue
    const excepted = exceptions.some(
      (e) => e.package === `${p.name}@${p.version}` && e.license === (p.license ?? ''),
    )
    if (!excepted) problems.push({ ...p, problem })
  }
  return problems.sort((a, b) => a.name.localeCompare(b.name))
}

/** Exceptions no package in the bundle needs any more, so the list doesn't keep stale entries. */
export function unusedExceptions(
  packages: Iterable<PackageInfo>,
  exceptions: Exception[],
): Exception[] {
  const used = new Set([...packages].map((p) => `${p.name}@${p.version}`))
  return exceptions.filter((e) => !used.has(e.package))
}

/** Reads the reviewed exceptions file: a JSON array of {package, license, reason}. */
export async function readExceptions(file: string): Promise<Exception[]> {
  const list = JSON.parse(await readFile(file, 'utf8')) as unknown
  if (!Array.isArray(list)) throw new Error(`${file}: expected a JSON array`)
  return list.map((e: Partial<Exception>, n) => {
    if (!e.package?.includes('@', 1) || typeof e.license !== 'string' || !e.reason?.trim()) {
      throw new Error(
        `${file}[${String(n)}]: needs "package" (name@version), "license" and a "reason"`,
      )
    }
    return { package: e.package, license: e.license, reason: e.reason }
  })
}

/** Folds the package.json forms of a licence into one string. */
export function declaredLicence(pkg: {
  license?: unknown
  licenses?: unknown
}): string | undefined {
  const one = (l: unknown): string | undefined =>
    typeof l === 'string'
      ? l
      : typeof l === 'object' && l !== null && 'type' in l && typeof l.type === 'string'
        ? l.type
        : undefined
  if (pkg.license !== undefined) return one(pkg.license)
  if (!Array.isArray(pkg.licenses)) return undefined
  // The deprecated array form: read it strictly, as if every entry applied.
  const all = pkg.licenses.map(one)
  if (all.length === 0 || all.some((l) => l === undefined)) return undefined
  return all.length === 1 ? all[0] : `(${all.join(' AND ')})`
}

/**
 * Finds the packages a bundle's modules come from: each module belongs to the nearest folder above
 * it whose package.json has a name. (Not "the folder below node_modules": some packages keep their
 * own sources in a folder called node_modules.) Nested package.json files that only set "type"
 * have no name, so they are skipped. `firstParty` names are left out.
 */
export async function packagesOf(
  moduleIds: Iterable<string>,
  firstParty: (name: string) => boolean,
): Promise<Map<string, PackageInfo>> {
  const dirs = new Set<string>()
  const nearest = new Map<string, string | null>()
  for (const id of moduleIds) {
    if (id.startsWith('\0') || !/^([a-zA-Z]:)?[\\/]/.test(id)) continue // virtual modules
    const file = id.split('?')[0] ?? id
    const dir = await nearestPackageDir(dirname(file), nearest)
    if (dir === null) throw new Error(`${file} belongs to no package.json with a name`)
    dirs.add(dir)
  }
  const out = new Map<string, PackageInfo>()
  for (const dir of dirs) {
    const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as {
      name?: string
      version?: string
      license?: unknown
      licenses?: unknown
    }
    const name = pkg.name ?? dir
    if (firstParty(name)) continue
    const version = pkg.version ?? '0.0.0'
    out.set(`${name}@${version}`, { name, version, license: declaredLicence(pkg) })
  }
  return out
}

async function nearestPackageDir(
  start: string,
  cache: Map<string, string | null>,
): Promise<string | null> {
  const seen: string[] = []
  let dir = start
  let found: string | null = null
  for (;;) {
    const cached = cache.get(dir)
    if (cached !== undefined) {
      found = cached
      break
    }
    seen.push(dir)
    const name = await readFile(join(dir, 'package.json'), 'utf8').then(
      (s) => (JSON.parse(s) as { name?: unknown }).name,
      () => undefined,
    )
    if (typeof name === 'string') {
      found = dir
      break
    }
    const up = dirname(dir)
    if (up === dir) break
    dir = up
  }
  for (const d of seen) cache.set(d, found)
  return found
}
