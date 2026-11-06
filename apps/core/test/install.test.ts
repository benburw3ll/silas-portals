// `cli install` (#192) on a temp home and a temp install folder. The builds are a few small
// files with a stamp, and the running app is a stand-in: asking it to quit, starting it and its
// health are injected, so no shell runs and nothing outside the temp folder is touched.
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { writeCoreFile } from '../src/core-file.ts'
import { parseBackupName } from '../src/db/backup.ts'
import { CliError } from '../src/ops/database.ts'
import { probeHome, runsCore } from '../src/ops/install-run.ts'
import {
  install,
  RECORD_FILE,
  rollback,
  STAGE_FILES,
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
    askQuit: note('quit'),
    running: () => Promise.resolve(false),
    forceQuit: note('force'),
    start: note('start'),
    probe: (expect) => Promise.resolve({ ok: true, detail: `build ${expect.id} answers` }),
    rename,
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

  it('backs the database up after the app has quit', async () => {
    // The app writes while it is being asked to quit: the backup must hold that write.
    const { sys } = fakeSystem({
      askQuit: () => {
        migrate('gratitude', '0000_first')
        return Promise.resolve()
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
