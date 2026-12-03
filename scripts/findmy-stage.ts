// `node scripts/findmy-stage.ts <folder>`: stages the Find My helper (ADR-0084 decision 4, #1373)
// into <folder>, which `pnpm desktop build` makes apps/desktop/dist/findmy. Windows only.
//   python\         the Windows embeddable Python, checked against its pinned SHA-256, with a
//                   ._pth that puts only its own library and site-packages\ on the path
//   site-packages\  the lock's packages, installed by pip with --require-hashes (pip itself
//                   isn't staged)
//   helper\         main.py
// Downloads come only from python.org and PyPI, into a cache outside the repo
// (SILAS_FINDMY_CACHE, by default %LOCALAPPDATA%\silas-portals-build\findmy), and every file is
// checked against its pin each time it is used. Once staged, the helper is started with the
// network switched off and must answer `version` and `selfTest`, or staging fails.
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import {
  fileOf,
  parseLock,
  parsePins,
  LAUNCHER_DIRS,
  PYPI_FILES_HOST,
  PYTHON_HOST,
  pthText,
  pythonStem,
  withoutLaunchers,
  type LockedWheel,
  type Pins,
} from './lib/findmy-stage.ts'

const repo = fileURLToPath(new URL('..', import.meta.url))
export const HELPER_DIR = join(repo, 'plugins', 'presence', 'helper')

/** Where downloads are kept between builds: never in the repo, never in a data home. */
export function cacheDir(): string {
  const configured = process.env.SILAS_FINDMY_CACHE
  if (configured !== undefined && configured !== '') return configured
  const local = process.env.LOCALAPPDATA
  if (local === undefined) throw new Error('LOCALAPPDATA is not set: set SILAS_FINDMY_CACHE.')
  return join(local, 'silas-portals-build', 'findmy')
}

const sha256Of = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

/**
 * The file at `url` in `dir`, checked against `sha256`: the cached copy when it matches, or a new
 * download from python.org or PyPI. A file that doesn't match is never kept.
 */
export async function fetchPinned(url: string, sha256: string, dir: string): Promise<string> {
  const host = new URL(url).host
  if (host !== PYTHON_HOST && host !== PYPI_FILES_HOST) {
    throw new Error(`Refused a download from ${host}: only python.org and PyPI.`)
  }
  const file = join(dir, fileOf(url))
  const cached = await readFile(file).catch(() => null)
  if (cached !== null && sha256Of(cached) === sha256) return file
  await mkdir(dir, { recursive: true })
  const res = await fetch(url, { redirect: 'error' })
  if (!res.ok) throw new Error(`${fileOf(url)}: ${host} answered ${String(res.status)}.`)
  const bytes = new Uint8Array(await res.arrayBuffer())
  if (sha256Of(bytes) !== sha256) {
    throw new Error(`${fileOf(url)} doesn't match its pinned SHA-256: nothing was kept.`)
  }
  await writeFile(`${file}.part`, bytes)
  await rename(`${file}.part`, file)
  return file
}

/** Windows' own tar (System32), which unpacks a zip; never one found on the PATH. */
export function unzip(zip: string, into: string): void {
  const root = process.env.SystemRoot ?? process.env.windir
  if (root === undefined) throw new Error('SystemRoot is not set.')
  const tar = spawnSync(join(root, 'System32', 'tar.exe'), ['-xf', zip, '-C', into], {
    stdio: 'inherit',
    windowsHide: true,
  })
  if (tar.status !== 0) throw new Error(`Couldn't unpack ${zip}.`)
}

/** The pinned Python and pip, read and checked. */
export const readPins = async (): Promise<Pins> =>
  parsePins(await readFile(join(HELPER_DIR, 'pins.json'), 'utf8'))

/** The lock, read and checked: a package line without its hash fails here. */
export const readLock = async (): Promise<LockedWheel[]> =>
  parseLock(await readFile(join(HELPER_DIR, 'requirements.lock'), 'utf8'))

/** The pinned embeddable Python, unpacked into `into` with its `._pth` replaced. */
export async function unpackPython(pins: Pins, cache: string, into: string): Promise<string> {
  const zip = await fetchPinned(pins.python.url, pins.python.sha256, join(cache, 'python'))
  await mkdir(into, { recursive: true })
  unzip(zip, into)
  await writeFile(
    join(into, `${pythonStem(pins.python.version)}._pth`),
    pthText(pins.python.version),
  )
  return join(into, 'python.exe')
}

/** Python's switches for every run: isolated, no bytecode written, UTF-8 pipes. */
export const PYTHON_FLAGS = ['-I', '-B', '-X', 'utf8'] as const

async function sizeOf(path: string): Promise<number> {
  const s = await stat(path)
  if (!s.isDirectory()) return s.size
  let total = 0
  for (const entry of await readdir(path)) total += await sizeOf(join(path, entry))
  return total
}

/**
 * Starts the staged helper with the network off, sends each request and answers each answer.
 * Fails when one doesn't come back ok within the time.
 */
export async function askStaged(
  python: string,
  script: string,
  requests: readonly Record<string, unknown>[],
  timeoutMs = 120_000,
): Promise<Record<string, unknown>[]> {
  const child = spawn(python, [...PYTHON_FLAGS, script], {
    shell: false,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'inherit'],
    env: {
      SystemRoot: process.env.SystemRoot ?? '',
      TEMP: process.env.TEMP ?? '',
      TMP: process.env.TMP ?? '',
      SILAS_FINDMY_OFFLINE: '1',
    },
  })
  const timer = setTimeout(() => child.kill(), timeoutMs)
  const lines = createInterface({ input: child.stdout })
  const answers: Record<string, unknown>[] = []
  try {
    for (const [i, request] of requests.entries()) {
      child.stdin.write(`${JSON.stringify({ id: i + 1, ...request })}\n`)
      const line = await new Promise<string>((resolve, reject) => {
        lines.once('line', resolve)
        child.once('exit', () => {
          reject(new Error(`The staged helper ended before it answered ${String(request.op)}.`))
        })
      })
      const answer = JSON.parse(line) as { id?: number; ok?: boolean; answer?: unknown }
      if (answer.id !== i + 1 || answer.ok !== true) {
        throw new Error(`The staged helper didn't answer ${String(request.op)}: ${line}`)
      }
      answers.push(answer.answer as Record<string, unknown>)
    }
    return answers
  } finally {
    clearTimeout(timer)
    child.stdin.end()
    child.kill()
  }
}

/**
 * Stages the helper into `out` (emptied first) and proves it answers with the network off.
 * Answers the staged folder's size in bytes.
 */
export async function stageFindMy(out: string): Promise<number> {
  if (process.platform !== 'win32') throw new Error('The Find My helper is staged on Windows only.')
  const [pins, lock] = [await readPins(), await readLock()]
  const cache = cacheDir()
  // Every wheel first, checked against the lock, so pip below needs no network at all.
  const wheels = join(cache, 'wheels')
  for (const wheel of lock) await fetchPinned(wheel.url, wheel.sha256, wheels)
  const pip = await fetchPinned(pins.pip.url, pins.pip.sha256, join(cache, 'pip'))

  await rm(out, { recursive: true, force: true })
  const python = await unpackPython(pins, cache, join(out, 'python'))
  const installed = spawnSync(
    python,
    [
      ...PYTHON_FLAGS,
      join(pip, 'pip'),
      'install',
      '--isolated',
      '--disable-pip-version-check',
      '--no-input',
      '--no-index',
      '--find-links',
      wheels,
      '--require-hashes',
      '--only-binary',
      ':all:',
      '--no-deps',
      '--no-compile',
      '--no-cache-dir',
      '--quiet',
      '--target',
      join(out, 'site-packages'),
      '--requirement',
      join(HELPER_DIR, 'requirements.lock'),
    ],
    { stdio: 'inherit', windowsHide: true },
  )
  if (installed.status !== 0) throw new Error("pip couldn't install the lock.")
  // Console scripts aren't run by anything: only the packages stay, and their RECORDs lose the
  // launchers' lines, so the same lock stages the same bytes from any folder.
  const site = join(out, 'site-packages')
  for (const dir of LAUNCHER_DIRS) await rm(join(site, dir), { recursive: true, force: true })
  for (const entry of await readdir(site)) {
    if (!entry.endsWith('.dist-info')) continue
    const record = join(site, entry, 'RECORD')
    const text = await readFile(record, 'utf8').catch(() => null)
    if (text !== null && withoutLaunchers(text) !== text) {
      await writeFile(record, withoutLaunchers(text))
    }
  }
  await mkdir(join(out, 'helper'), { recursive: true })
  await copyFile(join(HELPER_DIR, 'main.py'), join(out, 'helper', 'main.py'))

  const [version, selfTest] = await askStaged(python, join(out, 'helper', 'main.py'), [
    { op: 'version' },
    { op: 'selfTest' },
  ])
  // Both answered ok (askStaged fails otherwise); version also says what imported.
  if (typeof version?.pyicloud !== 'string' || typeof version.findmy !== 'string') {
    throw new Error(`The staged helper's libraries didn't load: ${JSON.stringify(version)}`)
  }
  if (selfTest === undefined) throw new Error("The staged helper didn't answer selfTest.")
  return sizeOf(out)
}

if (import.meta.main) {
  const out = process.argv[2]
  if (out === undefined) {
    console.error('Usage: node scripts/findmy-stage.ts <folder>')
    process.exit(2)
  }
  const bytes = await stageFindMy(out)
  console.log(`Staged the Find My helper in ${out} (${(bytes / 2 ** 20).toFixed(1)} MB).`)
}
