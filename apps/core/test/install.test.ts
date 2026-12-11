// `cli install` (#192) on a temp home and a temp install folder. The builds are a few small
// files with a stamp, and the running app is a stand-in: asking it to quit, starting it and its
// health are injected, so no shell runs and nothing outside the temp folder is touched.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { writeCoreFile } from '../src/core-file.ts'
import { parseBackupName } from '../src/db/backup.ts'
import { CliError } from '../src/ops/database.ts'
import { probeHome, runsCore } from '../src/ops/install-run.ts'
import {
  install,
  notCoreOnly,
  RECORD_FILE,
  rollback,
  SHELL_FILE,
  STAGE_FILES,
  tidy,
  type InstallOptions,
  type InstallRecord,
  type InstallSystem,
} from '../src/ops/install.ts'
import { resolvePaths } from '../src/paths.ts'
import { API_VERSION, BUILD_FILE, readBuild, type BuildInfo } from '../src/version.ts'

const OLD = 'aaaaaaaaaa'
const NEW = 'bbbbbbbbbb'

const stamp = (id: string): BuildInfo => ({
  id,
  commit: id,
  commitTime: '2026-01-01T00:00:00.000Z',
  dirty: false,
  builtAt: '2026-01-02T00:00:00.000Z',
})

async function makeBuild(dir: string, id: string): Promise<void> {
  await mkdir(join(dir, 'core'), { recursive: true })
  for (const file of STAGE_FILES) await writeFile(join(dir, file), `${id} ${file}`)
  await writeFile(join(dir, 'core', BUILD_FILE), JSON.stringify(stamp(id)))
  // Each build its own shell, unless a test shares one (shareShell).
  await writeFile(join(dir, SHELL_FILE), JSON.stringify({ id: `shell-${id}`, restartCore: true }))
}

const buildId = (dir: string): string => readBuild(join(dir, 'core')).id

let root: string
let opts: InstallOptions

/** Records a migration as applied, as a build that started on the home would. */
function migrate(owner: string, id: string): void {
  const db = new DatabaseSync(resolvePaths(opts.home).db)
  db.exec(
    'CREATE TABLE IF NOT EXISTS _migrations (owner TEXT NOT NULL, id TEXT NOT NULL, ' +
      'checksum TEXT NOT NULL, applied_at TEXT NOT NULL, PRIMARY KEY (owner, id)) STRICT',
  )
  db.prepare('INSERT INTO _migrations VALUES (?, ?, ?, ?)').run(owner, id, 'x', '2026-01-01')
  db.close()
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'wb-install-test-'))
  opts = {
    stage: join(root, 'stage'),
    // A space, as a real folder may have one.
    install: join(root, 'Program Files', 'App'),
    home: join(root, 'home'),
    cwd: root,
    force: false,
    healthMs: 5000,
    telegramMs: 20_000,
    settleMs: 1000,
    quitMs: 2000,
    giveUpMs: 10_000,
    coreStopMs: 3000,
  }
  await mkdir(opts.home, { recursive: true })
  await makeBuild(opts.stage, NEW)
  await makeBuild(opts.install, OLD)
  migrate('core', '0000_first')
  migrate('weight', '0000_first')
})
afterEach(() => rm(root, { recursive: true, force: true }))

function fakeSystem(over: Partial<InstallSystem> = {}) {
  let clock = 0
  const said: string[] = []
  const calls: string[] = []
  const note = (call: string) => () => {
    calls.push(call)
    return Promise.resolve()
  }
  const sys: InstallSystem = {
    askQuit: async () => (await note('quit')(), true),
    restartCore: async () => (await note('restart-core')(), true),
    running: () => Promise.resolve(false),
    shellRunning: () => Promise.resolve(false),
    coreRunning: () => Promise.resolve(false),
    forceQuit: note('force'),
    start: note('start'),
    probe: (expect) => Promise.resolve({ ok: true, detail: `build ${expect.id} answers` }),
    rename,
    unlink,
    sleep: (ms) => {
      clock += ms
      return Promise.resolve()
    },
    now: () => clock,
    say: (line) => {
      said.push(line)
    },
    ...over,
  }
  return { sys, said, calls }
}

const leftovers = async (): Promise<string[]> =>
  (await readdir(join(opts.install, '..'))).filter((name) => name !== 'App').sort()

/** Every path in a folder, relative to it. */
const tree = async (dir: string): Promise<string[]> =>
  (await readdir(dir, { recursive: true })).sort()

/**
 * An unlink that fails, as Windows' does, for a keyring module while `held()`: a helper from an
 * older build that keeps running has it loaded.
 */
const holding =
  (held: () => boolean) =>
  (file: string): Promise<void> =>
    held() && basename(file) === 'keyring.node'
      ? Promise.reject(
          Object.assign(new Error(`EPERM: operation not permitted, unlink '${file}'`), {
            code: 'EPERM',
          }),
        )
      : unlink(file)

/** The keyring's native module for this machine, as the app ships it; null when there is none. */
function keyringModule(): string | null {
  try {
    const keyring = createRequire(import.meta.url).resolve('@napi-rs/keyring')
    return createRequire(keyring).resolve(
      `@napi-rs/keyring-${process.platform}-${process.arch}-msvc`,
    )
  } catch {
    return null
  }
}
const KEYRING = process.platform === 'win32' ? keyringModule() : null

describe('tidy', () => {
  it('removes everything but a file it cannot delete, and returns', async () => {
    const dir = join(root, 'held')
    await mkdir(join(dir, 'core', 'deep'), { recursive: true })
    await writeFile(join(dir, 'a.txt'), 'a')
    await writeFile(join(dir, 'core', 'deep', 'b.txt'), 'b')
    await writeFile(join(dir, 'core', 'keyring.node'), 'module')
    let held = true
    const sys = { unlink: holding(() => held) }

    expect(await tidy(dir, sys)).toBe(false)
    expect(await tree(dir)).toEqual(['core', join('core', 'keyring.node')])
    held = false
    expect(await tidy(dir, sys)).toBe(true)
    expect(existsSync(dir)).toBe(false)
    expect(await tidy(dir, sys)).toBe(true)
  })

  // The real thing, on Windows: a recursive rm with retries never returns while a helper process
  // has the module loaded, where deleting that one file fails at once.
  it.skipIf(KEYRING === null)(
    'returns at once while another process has a native module in the folder loaded',
    async () => {
      const dir = join(root, 'held')
      await mkdir(join(dir, 'core', 'deep'), { recursive: true })
      await writeFile(join(dir, 'a.txt'), 'a')
      await writeFile(join(dir, 'core', 'deep', 'b.txt'), 'b')
      const file = join(dir, 'core', 'keyring.node')
      await copyFile(KEYRING ?? '', file)
      const helper = spawn(
        process.execPath,
        [
          '-e',
          "process.dlopen({ exports: {} }, process.argv[1]); console.log('loaded'); " +
            'setInterval(() => {}, 1000)',
          file,
        ],
        { stdio: ['ignore', 'pipe', 'inherit'] },
      )
      const exited = new Promise<void>((done) => {
        helper.once('exit', () => {
          done()
        })
        helper.once('error', () => {
          done()
        })
      })
      try {
        await new Promise<void>((loaded, failed) => {
          helper.stdout.once('data', () => {
            loaded()
          })
          void exited.then(() => {
            failed(new Error('the helper ended before it loaded the module'))
          })
        })
        const started = performance.now()
        expect(await tidy(dir, { unlink })).toBe(false)
        expect(performance.now() - started).toBeLessThan(3000)
        expect(await tree(dir)).toEqual(['core', join('core', 'keyring.node')])
      } finally {
        helper.kill()
        await exited
      }
      expect(await tidy(dir, { unlink })).toBe(true)
    },
    20_000,
  )
})

describe('install', () => {
  it('goes from a staged build to a healthy app and keeps the previous install', async () => {
    const { sys, said, calls } = fakeSystem()
    expect(await install(opts, sys)).toBe(0)

    expect(buildId(opts.install)).toBe(NEW)
    expect(buildId(`${opts.install}.prev`)).toBe(OLD)
    expect(await leftovers()).toEqual(['App.prev'])
    expect(calls).toEqual(['quit', 'start'])
    expect(said.at(-1)).toBe(`Healthy: build ${NEW} answers.`)

    // The database was backed up before the swap, and the record says what it held.
    const backups = await readdir(resolvePaths(opts.home).backups)
    expect(backups.map((name) => parseBackupName(name)?.kind)).toEqual(['install'])
    const record = JSON.parse(
      await readFile(join(`${opts.install}.prev`, RECORD_FILE), 'utf8'),
    ) as InstallRecord
    expect(record).toMatchObject({
      replacedBy: NEW,
      backup: join(resolvePaths(opts.home).backups, backups[0] ?? ''),
      migrations: [
        { owner: 'core', id: '0000_first' },
        { owner: 'weight', id: '0000_first' },
      ],
    })

    // The same build again: nothing to do while it is healthy.
    expect(await install(opts, sys)).toBe(0)
    expect(calls).toEqual(['quit', 'start'])
    // A run that was cut off after its swap left it stopped: the same line starts it.
    let up = false
    const cutOff = fakeSystem({
      probe: () => Promise.resolve({ ok: up, detail: up ? 'it answers' : 'nothing answers' }),
      start: () => {
        up = true
        return Promise.resolve()
      },
    })
    expect(await install(opts, cutOff.sys)).toBe(0)
    expect(cutOff.said.at(-1)).toBe('Healthy: it answers.')
    expect(await leftovers()).toEqual(['App.prev'])
    // Still not healthy after starting it: it stays, and the way back is named.
    const stillDown = fakeSystem({
      probe: () => Promise.resolve({ ok: false, detail: 'nothing answers' }),
    })
    expect(await install(opts, stillDown.sys)).toBe(1)
    expect(buildId(opts.install)).toBe(NEW)
    expect(stillDown.said.at(-1)).toContain(`To go back to build ${OLD}, run: `)
    expect(stillDown.said.at(-1)).toContain('install.cmd" --rollback')
  })

  it('installs a build whose stamp is cut off over one cut off the same way, never "already installed"', async () => {
    await shareShell()
    for (const dir of [opts.stage, opts.install]) {
      await writeFile(join(dir, 'core', BUILD_FILE), '{')
    }
    const { sys, said, calls } = fakeSystem()
    expect(await install(opts, sys)).toBe(0)
    expect(said.join('\n')).not.toContain('already installed')
    expect(calls).toEqual(['quit', 'start'])
    expect(await readFile(join(opts.install, STAGE_FILES[0] ?? ''), 'utf8')).toContain(NEW)
  })

  it('has nothing to do for the same build made without git, proven by its build time', async () => {
    await shareShell()
    const noGit = JSON.stringify({
      ...stamp('unknown'),
      commit: null,
      commitTime: null,
      dirty: null,
    })
    for (const dir of [opts.stage, opts.install]) {
      await writeFile(join(dir, 'core', BUILD_FILE), noGit)
    }
    const { sys, said, calls } = fakeSystem()
    expect(await install(opts, sys)).toBe(0)
    expect(said.at(-1)).toBe('Build unknown is already installed and healthy: nothing to do.')
    expect(calls).toEqual([])
  })

  it('backs the database up after the app has quit', async () => {
    // The app writes while it is being asked to quit: the backup must hold that write.
    const { sys } = fakeSystem({
      askQuit: () => {
        migrate('gratitude', '0000_first')
        return Promise.resolve(true)
      },
    })
    expect(await install(opts, sys)).toBe(0)
    const record = JSON.parse(
      await readFile(join(`${opts.install}.prev`, RECORD_FILE), 'utf8'),
    ) as InstallRecord
    expect(record.migrations).toContainEqual({ owner: 'gratitude', id: '0000_first' })
  })

  it("gives Telegram's first poll longer than core, and keeps a build whose poller is late", async () => {
    // Core answers at once; the poller shows polling only after 12 s, past core's 5 s.
    let looks = 0
    const { sys, said, calls } = fakeSystem({
      probe: () =>
        Promise.resolve(
          ++looks > 24
            ? { ok: true, detail: 'Telegram is polling' }
            : {
                ok: false,
                detail: "core runs, but Telegram isn't polling (backoff)",
                coreUp: true,
              },
        ),
    })
    expect(await install(opts, sys)).toBe(0)
    expect(buildId(opts.install)).toBe(NEW)
    expect(calls).toEqual(['quit', 'start'])
    expect(said.at(-1)).toBe('Healthy: Telegram is polling.')
  })

  it('swaps a build that fails its health check back, and says why', async () => {
    const { sys, said, calls } = fakeSystem({
      probe: (expect) =>
        Promise.resolve(
          expect.id === NEW
            ? {
                ok: false,
                detail: "core runs, but Telegram isn't polling (conflict)",
                coreUp: true,
              }
            : { ok: true, detail: `build ${expect.id} answers` },
        ),
    })
    expect(await install(opts, sys)).toBe(1)

    expect(buildId(opts.install)).toBe(OLD)
    expect(existsSync(join(opts.install, RECORD_FILE))).toBe(false)
    expect(await leftovers()).toEqual([])
    expect(calls).toEqual(['quit', 'start', 'quit', 'start'])
    expect(said).toContain(
      "Not healthy after 20 s: core runs, but Telegram isn't polling (conflict).",
    )
    expect(said).toContain(`Swapped back: build ${OLD} is in ${opts.install} again.`)
    expect(said.at(-1)).toContain(`build ${NEW} wasn't healthy`)
  })

  it('leaves an unhealthy build in place when it has migrated the database, and says so', async () => {
    const { sys, said } = fakeSystem({
      // The new build migrates core as it starts, then never gets healthy.
      start: () => {
        migrate('core', '0001_second')
        return Promise.resolve()
      },
      probe: () => Promise.resolve({ ok: false, detail: "core hasn't written core.json" }),
    })
    expect(await install(opts, sys)).toBe(1)

    expect(buildId(opts.install)).toBe(NEW)
    expect(buildId(`${opts.install}.prev`)).toBe(OLD)
    const last = said.at(-1) ?? ''
    expect(last).toContain('has already migrated the database (core/0001_second)')
    expect(last).toContain(resolvePaths(opts.home).backups)
  })

  it("names a shell that doesn't answer, and ends it only with --force (#1425)", async () => {
    // Its shell runs, and takes neither --restart-core nor --quit.
    await shareShell()
    let appRuns = true
    const running = (): Promise<boolean> => Promise.resolve(appRuns)
    const no = (): Promise<boolean> => Promise.resolve(false)
    const over = {
      running,
      shellRunning: running,
      coreRunning: running,
      askQuit: no,
      restartCore: no,
    }

    const stuck = fakeSystem(over)
    await expect(install(opts, stuck.sys)).rejects.toThrow(
      /didn't quit .* It doesn't answer: it is/,
    )
    const all = stuck.said.join('\n')
    expect(all).toContain("The running shell doesn't answer, so this is a full install instead.")
    expect(all).toContain("Silas Portals doesn't answer: it is stuck")
    expect(all).not.toContain('Quit Silas Portals from its tray icon')
    expect(stuck.calls).toEqual([])
    expect(buildId(opts.install)).toBe(OLD)

    const forced = fakeSystem({
      ...over,
      forceQuit: () => {
        appRuns = false
        return Promise.resolve()
      },
    })
    expect(await install({ ...opts, force: true }, forced.sys)).toBe(0)
    expect(forced.said).toContain("Silas Portals doesn't answer.")
    expect(buildId(opts.install)).toBe(NEW)
  })

  it('changes nothing while the app keeps running, and --force ends it', async () => {
    // An older previous install, which a failed run must not lose.
    await makeBuild(`${opts.install}.prev`, 'cccccccccc')
    // A build from before --quit: asking does nothing, so it keeps running.
    let appRuns = true
    const running = (): Promise<boolean> => Promise.resolve(appRuns)

    const stuck = fakeSystem({ running })
    await expect(install(opts, stuck.sys)).rejects.toThrow(/didn't quit within 1 minute,/)
    expect(buildId(opts.install)).toBe(OLD)
    expect(buildId(`${opts.install}.prev`)).toBe('cccccccccc')
    expect(await leftovers()).toEqual(['App.prev'])
    expect(stuck.said.some((line) => line.includes('Quit Silas Portals from its tray icon'))).toBe(
      true,
    )
    expect(stuck.calls).toEqual(['quit'])

    const forced = fakeSystem({
      running,
      forceQuit: () => {
        appRuns = false
        return Promise.resolve()
      },
    })
    expect(await install({ ...opts, force: true }, forced.sys)).toBe(0)
    expect(buildId(opts.install)).toBe(NEW)
    expect(buildId(`${opts.install}.prev`)).toBe(OLD)
    expect(await leftovers()).toEqual(['App.prev'])
  })

  it('finishes after a run that was cut off between its two renames', async () => {
    // What such a run leaves: no install folder, the build it set aside, half a copy, its lock.
    await rename(opts.install, `${opts.install}.prev`)
    await mkdir(`${opts.install}.new`)
    await writeFile(join(`${opts.install}.new`, 'node.exe'), 'half')
    const gone = spawnSync(process.execPath, ['-e', '']).pid
    await writeFile(`${opts.install}.lock`, String(gone))

    const { sys, calls } = fakeSystem()
    expect(await install(opts, sys)).toBe(0)
    expect(buildId(opts.install)).toBe(NEW)
    expect(buildId(`${opts.install}.prev`)).toBe(OLD)
    expect(await leftovers()).toEqual(['App.prev'])
    // Nothing was installed, so nothing was asked to quit.
    expect(calls).toEqual(['start'])
  })

  it("finishes when an older build's helper still holds files, and a later run clears them", async () => {
    // Two older builds whose helpers still run, each with its keyring module loaded: one in .prev,
    // and one an earlier run set aside in .prev.old and never got to remove.
    for (const { dir, id } of [
      { dir: `${opts.install}.prev`, id: 'cccccccccc' },
      { dir: `${opts.install}.prev.old`, id: 'dddddddddd' },
    ]) {
      await makeBuild(dir, id)
      await writeFile(join(dir, 'core', 'keyring.node'), id)
    }
    let helpersRun = true
    const { sys, said, calls } = fakeSystem({ unlink: holding(() => helpersRun) })
    expect(await install(opts, sys)).toBe(0)

    expect(buildId(opts.install)).toBe(NEW)
    expect(buildId(`${opts.install}.prev`)).toBe(OLD)
    expect(calls).toEqual(['quit', 'start'])
    expect(said.at(-1)).toBe(`Healthy: build ${NEW} answers.`)
    // Before the swap, the old .prev.old; after it, the .prev it replaced: each set aside with
    // only its held file left, and said once.
    expect(await leftovers()).toEqual(['App.leftover-1', 'App.leftover-2', 'App.prev'])
    for (const n of ['1', '2']) {
      const aside = `${opts.install}.leftover-${n}`
      expect(await tree(aside)).toEqual(['core', join('core', 'keyring.node')])
      expect(said).toContain(
        `${opts.install}.prev.old is still in use by an older build's helper and was left as ` +
          `${aside}; the next install clears it, or close the browser to free it now.`,
      )
    }

    // A run while they still run leaves them, and says so.
    const again = fakeSystem({ unlink: holding(() => helpersRun) })
    expect(await install(opts, again.sys)).toBe(0)
    expect(again.said).toContain(
      `${opts.install}.leftover-1 is still in use by an older build's helper and was left; ` +
        'the next install clears it, or close the browser to free it now.',
    )
    expect(await leftovers()).toEqual(['App.leftover-1', 'App.leftover-2', 'App.prev'])

    // Once the helpers have ended, the next run removes them.
    helpersRun = false
    expect(await install(opts, again.sys)).toBe(0)
    expect(await leftovers()).toEqual(['App.prev'])
  })

  it('names the program that holds a set-aside folder, and waits on it 10 s at most (#1124)', async () => {
    await makeBuild(`${opts.install}.prev`, 'cccccccccc')
    await makeBuild(`${opts.install}.prev.old`, 'dddddddddd')
    await writeFile(join(`${opts.install}.prev.old`, 'core', 'keyring.node'), 'module')
    // A held file in .prev.old can't be deleted, and the folder's move aside is busy twice first.
    const older = `${opts.install}.prev.old`
    const tries: number[] = []
    const clock = { now: () => 0 }
    const { sys, said } = fakeSystem({
      unlink: holding(() => true),
      holders: () => Promise.resolve([{ pid: 4242, name: 'browser link host' }]),
      rename: (from, to) => {
        if (from !== older) return rename(from, to)
        tries.push(clock.now())
        if (tries.length > 2) return rename(from, to)
        return Promise.reject(Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' }))
      },
    })
    clock.now = () => sys.now()
    expect(await install(opts, sys)).toBe(0)
    expect(said).toContain(
      `${older} is still in use by the browser link host (process 4242) and was left as ` +
        `${opts.install}.leftover-1; ` +
        'the next install clears it, or close the browser to free it now.',
    )
    expect(said.at(-1)).toBe(`Healthy: build ${NEW} answers.`)
    // Every try to move it aside came within 10 s of the first.
    expect(tries).toHaveLength(3)
    expect((tries.at(-1) ?? 0) - (tries[0] ?? 0)).toBeLessThanOrEqual(10_000)
    expect(await tree(`${opts.install}.leftover-1`)).toEqual(['core', join('core', 'keyring.node')])
  })

  it('refuses a half-made stage and a second run, changing nothing', async () => {
    await writeFile(`${opts.install}.lock`, String(process.pid))
    await expect(install(opts, fakeSystem().sys)).rejects.toThrow(/Another install is running/)
    await rm(`${opts.install}.lock`)

    await rm(join(opts.stage, 'node.exe'))
    await expect(install(opts, fakeSystem().sys)).rejects.toThrow(CliError)
    expect(buildId(opts.install)).toBe(OLD)
    expect(await leftovers()).toEqual([])
  })
})

describe('install --rollback', () => {
  it('puts the previous install back, even after a brand-new plugin migrated', async () => {
    expect(await install(opts, fakeSystem().sys)).toBe(0)
    migrate('newplugin', '0000_first')

    const { sys, said, calls } = fakeSystem()
    expect(await rollback(opts, sys)).toBe(0)
    expect(buildId(opts.install)).toBe(OLD)
    expect(existsSync(join(opts.install, RECORD_FILE))).toBe(false)
    expect(await leftovers()).toEqual([])
    expect(calls).toEqual(['quit', 'start'])
    expect(said.at(-1)).toBe(`Healthy: build ${OLD} answers.`)

    await expect(rollback(opts, sys)).rejects.toThrow(/nothing to roll back to/)
  })

  it('refuses when a portal the previous build ships was switched on after the install', async () => {
    // The previous build ships migrations for a dev-only portal this home never switched on
    // (#201), so the database alone doesn't show that build knows it.
    await mkdir(join(opts.install, 'core', 'assets', 'plugins', 'lab', 'migrations'), {
      recursive: true,
    })
    expect(await install(opts, fakeSystem().sys)).toBe(0)
    migrate('lab', '0000_first')

    const refusal = await rollback(opts, fakeSystem().sys).catch((err: unknown) => err)
    expect(refusal).toBeInstanceOf(CliError)
    expect((refusal as CliError).message).toContain('has migrated the database (lab/0000_first)')
    expect(buildId(opts.install)).toBe(NEW)
  })

  it('refuses when the newer build migrated core or an existing plugin', async () => {
    expect(await install(opts, fakeSystem().sys)).toBe(0)
    migrate('weight', '0001_second')

    const { sys, calls } = fakeSystem()
    const refusal = await rollback(opts, sys).catch((err: unknown) => err)
    expect(refusal).toBeInstanceOf(CliError)
    const message = (refusal as CliError).message
    expect(message).toContain('has migrated the database (weight/0001_second)')
    expect(message).toContain(resolvePaths(opts.home).backups)
    expect(calls).toEqual([])
    expect(buildId(opts.install)).toBe(NEW)
    expect(buildId(`${opts.install}.prev`)).toBe(OLD)
  })
})

/**
 * The stage and the install hold the same shell: the same stamp and node.exe. The exe's bytes
 * still differ (makeBuild), as they do after every link.
 */
async function shareShell(id = 'shell-1'): Promise<void> {
  for (const dir of [opts.stage, opts.install]) {
    await writeFile(join(dir, 'node.exe'), 'node 26')
    await writeFile(join(dir, SHELL_FILE), JSON.stringify({ id, restartCore: true }))
  }
}

/**
 * A running shell, as core_proc.rs runs core: --restart-core stops core, and core starts again,
 * from whatever core\ holds then, as soon as no hold file is there.
 */
function runningShell(healthy: (build: string) => boolean = () => true) {
  const hold = resolvePaths(opts.home).holdFile
  const core = { up: true, build: buildId(opts.install) }
  const tick = (): void => {
    if (!core.up && !existsSync(hold)) {
      core.up = true
      core.build = buildId(opts.install)
    }
  }
  const fake = fakeSystem({
    shellRunning: () => Promise.resolve(true),
    coreRunning: () => {
      tick()
      return Promise.resolve(core.up)
    },
    probe: (expect) => {
      tick()
      const ok = core.up && core.build === expect.id && healthy(core.build)
      return Promise.resolve({ ok, detail: `build ${core.build} ${ok ? 'answers' : 'fails'}` })
    },
  })
  fake.sys.restartCore = () => {
    fake.calls.push('restart-core')
    core.up = false
    return Promise.resolve(true)
  }
  return fake
}

describe('a core-only install (#198)', () => {
  it('proves that only core\\ differs before it swaps core\\ alone', async () => {
    expect(await notCoreOnly(opts.stage, opts.install)).toBe('the shell (SilasPortals.exe) changed')
    await rm(join(opts.install, SHELL_FILE))
    expect(await notCoreOnly(opts.stage, opts.install)).toMatch(/installed shell has no shell/)
    await shareShell()
    expect(await notCoreOnly(opts.stage, opts.install)).toBeNull()
    await writeFile(join(opts.stage, 'node.exe'), 'node 27')
    expect(await notCoreOnly(opts.stage, opts.install)).toBe('node.exe changed')
    await writeFile(join(opts.stage, 'node.exe'), 'node 26')
    await writeFile(join(opts.stage, 'extra.dll'), 'x')
    expect(await notCoreOnly(opts.stage, opts.install)).toBe('extra.dll is new')
    await rm(join(opts.stage, 'extra.dll'))
    await shareShell()
    await writeFile(
      join(opts.stage, SHELL_FILE),
      JSON.stringify({ id: 'shell-2', restartCore: true }),
    )
    expect(await notCoreOnly(opts.stage, opts.install)).toBe('the shell (SilasPortals.exe) changed')

    // The same core build, but no shell stamp installed: not "nothing to do", a full install.
    await makeBuild(opts.install, NEW)
    await rm(join(opts.install, SHELL_FILE))
    const { sys, calls } = fakeSystem()
    expect(await install(opts, sys)).toBe(0)
    expect(calls).toEqual(['quit', 'start'])
  })

  it('swaps core\\ while the shell runs, and --rollback puts the previous build back', async () => {
    await shareShell()
    const exe = await readFile(join(opts.install, 'SilasPortals.exe'), 'utf8')
    const { sys, said, calls } = runningShell()
    expect(await install(opts, sys)).toBe(0)

    // The shell was never asked to quit or started: it only restarted core.
    expect(calls).toEqual(['restart-core'])
    expect(buildId(opts.install)).toBe(NEW)
    expect(await readFile(join(opts.install, 'SilasPortals.exe'), 'utf8')).toBe(exe)
    // .prev is the installed build exactly, with what the database held.
    expect(buildId(`${opts.install}.prev`)).toBe(OLD)
    expect(await readFile(join(`${opts.install}.prev`, 'SilasPortals.exe'), 'utf8')).toBe(exe)
    const record = JSON.parse(
      await readFile(join(`${opts.install}.prev`, RECORD_FILE), 'utf8'),
    ) as InstallRecord
    expect(record.migrations).toContainEqual({ owner: 'core', id: '0000_first' })
    expect(existsSync(resolvePaths(opts.home).holdFile)).toBe(false)
    expect(await leftovers()).toEqual(['App.prev'])
    expect(said.at(-1)).toBe(`Healthy: build ${NEW} answers.`)

    expect(await rollback(opts, fakeSystem().sys)).toBe(0)
    expect(buildId(opts.install)).toBe(OLD)
  })

  it('says Healthy before it clears the older previous install (#1114)', async () => {
    await shareShell()
    await makeBuild(`${opts.install}.prev`, 'cccccccccc')
    await writeFile(join(`${opts.install}.prev`, 'core', 'keyring.node'), 'module')
    const { sys, said } = runningShell()
    sys.unlink = holding(() => true)
    expect(await install(opts, sys)).toBe(0)
    expect(said.at(-2)).toBe(`Healthy: build ${NEW} answers.`)
    expect(said.at(-1)).toContain('.prev.old is still in use')
  })

  it("swaps core\\ back when the new core isn't healthy, and keeps the .prev it had", async () => {
    await shareShell()
    await makeBuild(`${opts.install}.prev`, 'cccccccccc')
    const { sys, said, calls } = runningShell((build) => build !== NEW)
    expect(await install(opts, sys)).toBe(1)

    expect(calls).toEqual(['restart-core', 'restart-core'])
    expect(buildId(opts.install)).toBe(OLD)
    expect(buildId(`${opts.install}.prev`)).toBe('cccccccccc')
    expect(existsSync(resolvePaths(opts.home).holdFile)).toBe(false)
    expect(await leftovers()).toEqual(['App.prev'])
    expect(said).toContain(`Healthy: build ${OLD} answers.`)
    expect(said.at(-1)).toContain(`The install was undone, because build ${NEW} wasn't healthy`)
  })

  it('leaves a new core that migrated the database, and --rollback refuses it', async () => {
    await shareShell()
    let migrated = false
    const { sys, said } = runningShell((build) => {
      if (build === NEW && !migrated) {
        migrate('core', '0001_next')
        migrated = true
      }
      return build !== NEW
    })
    expect(await install(opts, sys)).toBe(1)
    expect(buildId(opts.install)).toBe(NEW)
    expect(said.at(-1)).toContain('already migrated the database (core/0001_next)')
    await expect(rollback(opts, fakeSystem().sys)).rejects.toThrow(/Can't roll back/)
  })

  it('changes nothing when core starts again while it is held', async () => {
    await shareShell()
    // A shell that lets the hold lapse: core is back by the check made just before the swap.
    let looks = 0
    const { sys } = runningShell()
    sys.coreRunning = () => Promise.resolve(++looks > 1)
    await expect(install(opts, sys)).rejects.toThrow(
      /couldn't be swapped \(core started again while it was held\), so nothing was changed/,
    )
    expect(buildId(opts.install)).toBe(OLD)
    expect(existsSync(resolvePaths(opts.home).holdFile)).toBe(false)
    expect(await leftovers()).toEqual([])
  })

  it("does the full install when the running shell doesn't stop core", async () => {
    await shareShell()
    // A shell that doesn't know --restart-core: core keeps running.
    const { sys, said, calls } = fakeSystem({
      shellRunning: () => Promise.resolve(true),
      coreRunning: () => Promise.resolve(true),
    })
    expect(await install(opts, sys)).toBe(0)
    expect(calls).toEqual(['restart-core', 'quit', 'start'])
    expect(said.join('\n')).toContain('so this is a full install instead')
    expect(buildId(opts.install)).toBe(NEW)
    expect(existsSync(resolvePaths(opts.home).holdFile)).toBe(false)
    expect(await leftovers()).toEqual(['App.prev'])
  })

  it('puts the installed core\\ back after a run cut off mid-swap', async () => {
    await mkdir(`${opts.install}.new`)
    await rename(join(opts.install, 'core'), join(`${opts.install}.new`, 'core'))
    await writeFile(resolvePaths(opts.home).holdFile, '{}')
    const { sys, said } = fakeSystem()
    expect(await install(opts, sys)).toBe(0)
    expect(said).toContain(
      `An earlier run was cut off: the installed core\\ is back in ${join(opts.install, 'core')}.`,
    )
    expect(buildId(`${opts.install}.prev`)).toBe(OLD)
    expect(existsSync(resolvePaths(opts.home).holdFile)).toBe(false)
  })
})

describe('the app still running', () => {
  it("counts core's Node, not the status line on the same Node", () => {
    expect(runsCore('"C:\\App\\node.exe" "C:\\App\\core\\core.mjs"')).toBe(true)
    expect(runsCore('C:\\App\\node.exe core\\core.mjs --x')).toBe(true)
    expect(runsCore('C:\\App\\node.exe core\\claude-statusline.mjs')).toBe(false)
    expect(runsCore('C:\\App\\node.exe core\\cli.mjs install')).toBe(false)
  })
})

describe('probeHome', () => {
  it('wants the expected build to answer, and Telegram polling when it is on', async () => {
    let body: unknown = { ok: true, build: stamp(NEW), telegram: 'polling' }
    const server = createServer((_req, res) => {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(body))
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    try {
      expect(await probeHome(opts.home, stamp(NEW))).toMatchObject({ ok: false })
      await writeCoreFile(resolvePaths(opts.home).coreFile, {
        port: (server.address() as AddressInfo).port,
        pid: process.pid,
        apiVersion: API_VERSION,
        version: '0.0.0',
        startedAt: new Date().toISOString(),
      })
      expect(await probeHome(opts.home, stamp(NEW))).toEqual({
        ok: true,
        detail: `build ${NEW} answers, Telegram is polling`,
      })
      expect(await probeHome(opts.home, stamp(OLD))).toEqual({
        ok: false,
        detail: `build ${NEW} is running, not build ${OLD}`,
      })
      body = { ok: true, build: stamp(NEW), telegram: 'conflict' }
      expect(await probeHome(opts.home, stamp(NEW))).toEqual({
        ok: false,
        detail: "core runs, but Telegram isn't polling (conflict)",
        coreUp: true,
      })
    } finally {
      await new Promise((done) => server.close(done))
    }
  })
})
