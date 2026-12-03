// The Find My helper's pins and lock, read and written (ADR-0084 decision 4, #1373): the pure
// parts of `scripts/findmy-lock.ts` (which writes the lock) and `scripts/findmy-stage.ts` (which
// stages the helper for `pnpm desktop build`). Everything the build runs comes from two hosts:
// the embeddable Python from python.org, pip and every package from PyPI, each pinned by SHA-256.
// A lock line without its hash is refused here, so pip's `--require-hashes` is never the only
// guard.

/** The only hosts the lock script and the stage may download from. */
export const PYTHON_HOST = 'www.python.org'
export const PYPI_FILES_HOST = 'files.pythonhosted.org'

/** A pin under this many days old is refused, as pnpm's `minimumReleaseAge` refuses one. */
export const MIN_AGE_DAYS = 3

/** One pinned download: its version, where it comes from and its SHA-256. */
export interface Pin {
  version: string
  url: string
  sha256: string
}

/** `plugins/presence/helper/pins.json`: the embeddable Python and the pip that installs the lock. */
export interface Pins {
  python: Pin
  pip: Pin
}

/** One package of the lock: the wheel pip installs, where it comes from and its hash. */
export interface LockedWheel {
  name: string
  version: string
  /** The wheel's file name, as PyPI serves it (the URL's last part, decoded). */
  file: string
  url: string
  sha256: string
  /** When PyPI says it was uploaded, as ISO text. */
  uploaded: string
}

/** The lock or the pins don't read. The message names the line; neither file holds a secret. */
export class LockError extends Error {
  override name = 'LockError'
}

const SHA256 = /^[0-9a-f]{64}$/

function httpsOn(url: string, host: string, what: string): void {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new LockError(`${what}: not a URL`)
  }
  if (parsed.protocol !== 'https:' || parsed.host !== host) {
    throw new LockError(`${what}: only https://${host}/ is allowed`)
  }
}

/** The file a URL names, decoded: PyPI spells an epoch's `!` as `%21`. */
export const fileOf = (url: string): string =>
  decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '')

/** PEP 503's normal form of a distribution's name. */
export const normalName = (name: string): string => name.toLowerCase().replaceAll(/[-_.]+/g, '-')

const PYTHON_VERSION = /^3\.(\d{1,2})\.\d{1,3}$/

/** `pins.json`, checked: both pins on their own host with a SHA-256. */
export function parsePins(text: string): Pins {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new LockError('pins.json is not JSON')
  }
  const pin = (key: 'python' | 'pip', host: string): Pin => {
    const value = (raw as Record<string, Record<string, unknown> | undefined> | null)?.[key]
    const { version, url, sha256 } = value ?? {}
    if (typeof version !== 'string' || typeof url !== 'string' || typeof sha256 !== 'string') {
      throw new LockError(`pins.json: ${key} needs a version, a url and a sha256`)
    }
    if (!SHA256.test(sha256)) throw new LockError(`pins.json: ${key}'s sha256 isn't 64 hex digits`)
    httpsOn(url, host, `pins.json: ${key}`)
    return { version, url, sha256 }
  }
  const python = pin('python', PYTHON_HOST)
  if (!PYTHON_VERSION.test(python.version) || !fileOf(python.url).endsWith('-embed-amd64.zip')) {
    throw new LockError('pins.json: python must be a 3.x Windows embeddable package (amd64)')
  }
  const pip = pin('pip', PYPI_FILES_HOST)
  if (!fileOf(pip.url).endsWith('-py3-none-any.whl')) {
    throw new LockError('pins.json: pip must be its py3-none-any wheel')
  }
  return { python, pip }
}

/** The embeddable Python's own name for its DLL and path file: "python313" for 3.13.x. */
export function pythonStem(version: string): string {
  const minor = PYTHON_VERSION.exec(version)?.[1]
  if (minor === undefined) throw new LockError(`not a Python 3 version: ${version}`)
  return `python3${minor}`
}

/**
 * The staged Python's `._pth`: its own standard library and DLLs, and the staged packages. No
 * `import site`, so no user folder, no environment variable and no `.pth` file adds a path.
 */
export const pthText = (version: string): string =>
  [`${pythonStem(version)}.zip`, '.', '../site-packages', ''].join('\r\n')

/**
 * Whether a wheel runs on the staged Python: Windows amd64 or any platform, for CPython 3.13
 * (its own ABI or the stable ABI) or pure Python 3. Anything else, an sdist above all, is refused.
 */
export function wheelFits(file: string, cpython = 'cp313'): boolean {
  const m = /^[^-]+-[^-]+(?:-\d[^-]*)?-([^-]+)-([^-]+)-([^-]+)\.whl$/.exec(file)
  if (m === null) return false
  const tags = (i: number): string[] => (m[i] ?? '').split('.')
  const [py, abi, platform] = [tags(1), tags(2), tags(3)]
  const minor = Number(cpython.slice(3))
  if (!platform.some((t) => t === 'win_amd64' || t === 'any')) return false
  if (abi.includes(cpython)) return py.includes(cpython)
  if (abi.includes('abi3')) {
    return py.some((t) => {
      const v = /^cp3(\d+)$/.exec(t)?.[1]
      return v !== undefined && Number(v) <= minor
    })
  }
  if (abi.includes('none')) return py.some((t) => t === 'py3' || t === cpython)
  return false
}

/** The comment above each lock line: where the wheel comes from, and when PyPI got it. */
const SOURCE = /^#\s+(https:\/\/\S+)\s+\(uploaded (\S+)\)$/
/** A pinned requirement: `name==version` and its options. */
const REQUIREMENT = /^([A-Za-z0-9][A-Za-z0-9._-]*)==(\S+)((?:\s+\S+)*)$/
const HASH = /^--hash=sha256:([0-9a-f]{64})$/

/**
 * The lock, checked line by line. Each package is one line, `name==version
 * --hash=sha256:<hex>`, under a comment naming its wheel's URL on PyPI and its upload time. A
 * package line without a hash, with another option, or without its source comment fails, and so
 * does a wheel that doesn't fit the staged Python, a URL on any other host, or a name twice.
 */
export function parseLock(text: string): LockedWheel[] {
  const wheels: LockedWheel[] = []
  const seen = new Set<string>()
  let source: { url: string; uploaded: string } | null = null
  for (const [i, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim()
    const at = `requirements.lock line ${String(i + 1)}`
    if (line === '') continue
    if (line.startsWith('#')) {
      const s = SOURCE.exec(line)
      if (s?.[1] !== undefined && s[2] !== undefined) source = { url: s[1], uploaded: s[2] }
      continue
    }
    const r = REQUIREMENT.exec(line)
    const [name, version] = [r?.[1], r?.[2]]
    if (name === undefined || version === undefined) {
      throw new LockError(`${at}: not a pinned requirement (name==version)`)
    }
    const options = (r?.[3] ?? '').trim().split(/\s+/).filter(Boolean)
    const sha256 = options.length === 1 ? HASH.exec(options[0] ?? '')?.[1] : undefined
    if (sha256 === undefined) {
      throw new LockError(`${at}: ${name} needs exactly one --hash=sha256:<64 hex digits>`)
    }
    if (source === null) throw new LockError(`${at}: ${name} has no source comment above it`)
    httpsOn(source.url, PYPI_FILES_HOST, at)
    const file = fileOf(source.url)
    if (!wheelFits(file)) throw new LockError(`${at}: ${file} isn't a wheel for the staged Python`)
    const [fileName = '', fileVersion] = file.split('-')
    if (normalName(fileName) !== normalName(name) || fileVersion !== version) {
      throw new LockError(`${at}: ${file} isn't ${name} ${version}`)
    }
    if (Number.isNaN(Date.parse(source.uploaded))) throw new LockError(`${at}: no upload time`)
    if (seen.has(normalName(name))) throw new LockError(`${at}: ${name} is listed twice`)
    seen.add(normalName(name))
    wheels.push({ name, version, file, url: source.url, sha256, uploaded: source.uploaded })
    source = null
  }
  if (wheels.length === 0) throw new LockError('requirements.lock pins no package')
  return wheels
}

/** The lock's text, sorted by name, which `parseLock` reads back as the same list. */
export function formatLock(wheels: readonly LockedWheel[]): string {
  const sorted = [...wheels].sort((a, b) => normalName(a.name).localeCompare(normalName(b.name)))
  return [
    "# The Find My helper's packages (plugins/presence/helper), each pinned with its hash.",
    '# Written by `node scripts/findmy-lock.ts` from requirements.in: never edit it by hand.',
    `# Wheels for the staged Python (CPython 3.13, Windows amd64), none under ${String(MIN_AGE_DAYS)} days old`,
    '# when the script ran. `pnpm desktop build` installs them with pip --require-hashes.',
    ...sorted.flatMap((w) => [
      '',
      `# ${w.url} (uploaded ${w.uploaded})`,
      `${w.name}==${w.version} --hash=sha256:${w.sha256}`,
    ]),
    '',
  ].join('\n')
}

/** Whether a file uploaded at `uploaded` is under the minimum age at `now`. */
export const tooNew = (uploaded: string, now: Date, days = MIN_AGE_DAYS): boolean =>
  now.getTime() - Date.parse(uploaded) < days * 24 * 60 * 60 * 1000

/**
 * Why the pinned Python can't be locked yet, from the Last-Modified python.org sends with its
 * embeddable zip; null when it is old enough. A missing or unreadable date counts as too new.
 */
export function pythonTooNew(
  version: string,
  lastModified: string | null,
  now: Date,
  days = MIN_AGE_DAYS,
): string | null {
  const published = lastModified === null ? Number.NaN : Date.parse(lastModified)
  if (Number.isNaN(published)) {
    return `python.org sent no date for Python ${version}, so its age can't be checked.`
  }
  if (!tooNew(new Date(published).toISOString(), now, days)) return null
  const age = (now.getTime() - published) / (24 * 60 * 60 * 1000)
  return `Python ${version} was published ${age.toFixed(1)} days ago: under ${String(days)} days.`
}

/** Where pip puts console-script launchers under `--target`. Nothing runs them: staging removes both. */
export const LAUNCHER_DIRS = ['bin', 'Scripts'] as const

/**
 * A package's RECORD without the lines for the launchers staging removed. A launcher holds the
 * absolute path it was installed to, so its line made every stage differ from the last one, and the
 * installer's core-only path compares everything outside core\ byte for byte.
 */
export const withoutLaunchers = (record: string): string =>
  record
    .split(/(?<=\n)/)
    .filter((line) => !LAUNCHER_DIRS.some((dir) => line.startsWith(`../../${dir}/`)))
    .join('')

/** One package of pip's `--report`: what it resolved, and from where. */
export interface Resolved {
  name: string
  version: string
  url: string
  sha256: string
}

/** The packages of a `pip install --dry-run --report` file, each with its URL and SHA-256. */
export function readReport(text: string): Resolved[] {
  const report = JSON.parse(text) as {
    install?: {
      metadata?: { name?: string; version?: string }
      download_info?: { url?: string; archive_info?: { hashes?: { sha256?: string } } }
    }[]
  }
  return (report.install ?? []).map((item, i) => {
    const name = item.metadata?.name
    const version = item.metadata?.version
    const url = item.download_info?.url
    const sha256 = item.download_info?.archive_info?.hashes?.sha256
    if (name === undefined || version === undefined || url === undefined || sha256 === undefined) {
      throw new LockError(`pip's report: package ${String(i)} has no name, version, url or sha256`)
    }
    if (!SHA256.test(sha256)) throw new LockError(`pip's report: ${name}'s sha256 isn't hex`)
    return { name, version, url, sha256 }
  })
}
