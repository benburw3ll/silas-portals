// `node scripts/findmy-lock.ts`: writes plugins/presence/helper/requirements.lock from
// requirements.in (ADR-0084 decision 4, #1373). Run it by hand when a pin changes; Windows only.
// pip resolves on the pinned embeddable Python itself (run from its pinned wheel), wheels only,
// skipping anything uploaded under 3 days ago (`--uploaded-prior-to`). Each resolved file is then
// checked against PyPI's own record: the same SHA-256, and an upload time at least 3 days old, or
// nothing is written. The pinned pip wheel's upload time is checked the same way, and so is the
// pinned Python's, by the date python.org sends with its embeddable zip.
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  cacheDir,
  fetchPinned,
  HELPER_DIR,
  PYTHON_FLAGS,
  readPins,
  unpackPython,
} from './findmy-stage.ts'
import {
  fileOf,
  formatLock,
  MIN_AGE_DAYS,
  parseLock,
  PYPI_FILES_HOST,
  pythonTooNew,
  readReport,
  tooNew,
  wheelFits,
  type LockedWheel,
} from './lib/findmy-stage.ts'

/** PyPI's record of one file: its SHA-256 and upload time, from its JSON API. */
async function pypiFile(
  name: string,
  version: string,
  file: string,
): Promise<{ sha256: string; uploaded: string }> {
  const res = await fetch(
    `https://pypi.org/pypi/${encodeURIComponent(name)}/${encodeURIComponent(version)}/json`,
  )
  if (!res.ok) throw new Error(`PyPI has no ${name} ${version} (${String(res.status)}).`)
  const body = (await res.json()) as {
    urls?: { filename?: string; digests?: { sha256?: string }; upload_time_iso_8601?: string }[]
  }
  const entry = body.urls?.find((u) => u.filename === file)
  const sha256 = entry?.digests?.sha256
  const uploaded = entry?.upload_time_iso_8601
  if (sha256 === undefined || uploaded === undefined) {
    throw new Error(`PyPI doesn't list ${file} for ${name} ${version}.`)
  }
  return { sha256, uploaded }
}

if (process.platform !== 'win32') {
  console.error('The Find My lock is resolved on Windows, by the Python it is staged with.')
  process.exit(1)
}
const pins = await readPins()
const now = new Date()
const cache = cacheDir()

// The pinned Python's age, asked of python.org every run: the cached zip says nothing about it.
const pythonHead = await fetch(pins.python.url, { method: 'HEAD', redirect: 'error' })
if (!pythonHead.ok) {
  throw new Error(
    `python.org answered ${String(pythonHead.status)} for Python ${pins.python.version}.`,
  )
}
const pythonAge = pythonTooNew(pins.python.version, pythonHead.headers.get('last-modified'), now)
if (pythonAge !== null) throw new Error(pythonAge)

const pipRecord = await pypiFile('pip', pins.pip.version, fileOf(pins.pip.url))
if (pipRecord.sha256 !== pins.pip.sha256) throw new Error("pins.json's pip SHA-256 isn't PyPI's.")
if (tooNew(pipRecord.uploaded, now)) {
  throw new Error(`pip ${pins.pip.version} is under ${String(MIN_AGE_DAYS)} days old.`)
}
const pip = await fetchPinned(pins.pip.url, pins.pip.sha256, join(cache, 'pip'))
const work = await mkdtemp(join(tmpdir(), 'findmy-lock-'))
try {
  const python = await unpackPython(pins, cache, join(work, 'python'))
  const report = join(work, 'report.json')
  const resolved = spawnSync(
    python,
    [
      ...PYTHON_FLAGS,
      join(pip, 'pip'),
      'install',
      '--isolated',
      '--disable-pip-version-check',
      '--no-input',
      '--dry-run',
      '--ignore-installed',
      '--only-binary',
      ':all:',
      '--uploaded-prior-to',
      `P${String(MIN_AGE_DAYS)}D`,
      '--index-url',
      'https://pypi.org/simple',
      '--cache-dir',
      join(cache, 'pip-cache'),
      '--quiet',
      '--report',
      report,
      '--requirement',
      join(HELPER_DIR, 'requirements.in'),
    ],
    { stdio: 'inherit', windowsHide: true },
  )
  if (resolved.status !== 0) throw new Error("pip couldn't resolve requirements.in.")

  const wheels: LockedWheel[] = []
  for (const r of readReport(await readFile(report, 'utf8'))) {
    const file = fileOf(r.url)
    if (new URL(r.url).host !== PYPI_FILES_HOST || !wheelFits(file)) {
      throw new Error(`${file} isn't a PyPI wheel for the staged Python.`)
    }
    const record = await pypiFile(r.name, r.version, file)
    if (record.sha256 !== r.sha256) throw new Error(`${file}: pip and PyPI disagree on its hash.`)
    if (tooNew(record.uploaded, now)) {
      throw new Error(
        `${file} was uploaded ${record.uploaded}: under ${String(MIN_AGE_DAYS)} days.`,
      )
    }
    wheels.push({ ...r, file, uploaded: record.uploaded })
  }
  const text = formatLock(wheels)
  parseLock(text) // the stage reads it back the same way
  await writeFile(join(HELPER_DIR, 'requirements.lock'), text)
  console.log(`Wrote requirements.lock: ${String(wheels.length)} packages, each with its hash.`)
} finally {
  await rm(work, { recursive: true, force: true })
}
