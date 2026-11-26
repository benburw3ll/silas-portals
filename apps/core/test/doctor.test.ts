import { defineManifest, definePlugin, needsSetup, READY } from '@silas/sdk'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BROWSER } from '../src/auth/scopes.ts'
import { TokenRegistry } from '../src/auth/tokens.ts'
import { runBackup } from '../src/backup/run.ts'
import { keyIdOf } from '../src/backup/format.ts'
import { writeExported, writeFolder } from '../src/backup/settings.ts'
import { fileProvider } from '../src/secrets/key-provider.ts'
import { DEFAULT_HOME_DIR, loadConfig, type Config } from '../src/config.ts'
import { startCore, type RunningCore } from '../src/core.ts'
import { backupFileName } from '../src/db/backup.ts'
import { openDatabase } from '../src/db/client.ts'
import { diskProbeCommands, doctor, type Check, type RunCommand } from '../src/ops/doctor.ts'
import { CliError } from '../src/ops/database.ts'
import { listSecrets, setSecret } from '../src/ops/secrets.ts'
import { resolvePaths } from '../src/paths.ts'
import { writeSeen } from '../src/plugins/browser-seen.ts'
import { ProfileStore } from '../src/profile/store.ts'
import { Scrubber } from '../src/secrets/scrubber.ts'
import { TelegramError } from '../src/telegram/client.ts'
import { FakeTelegramClient } from '../src/telegram/fake-client.ts'
import { TelegramStore } from '../src/telegram/store.ts'
import { examplePlugin, silentLogger, tempHome, testConfig } from './helpers.ts'

let home: string
let cleanup: () => Promise<void>
let core: RunningCore | undefined
beforeEach(async () => {
  ;({ home, cleanup } = await tempHome())
})
afterEach(async () => {
  await core?.stop('test done')
  core = undefined
  await cleanup()
})

const levels = (checks: Check[]) => Object.fromEntries(checks.map((c) => [c.name, c.level]))
const detail = (checks: Check[], name: string) => checks.find((c) => c.name === name)?.detail
const run = (config: Config) =>
  doctor(config, { plugins: [examplePlugin], nodeVersion: '26.13.0', platform: 'linux' })

/** Starts core once so the home has a database, a key and a saved profile, then stops it. */
async function preparedHome(overrides: Partial<Config> = {}): Promise<Config> {
  const config = testConfig(home, overrides)
  const started = await startCore(config, { stdout: false, plugins: [examplePlugin] })
  await started.profile.update({ timeZone: 'UTC' })
  await started.stop('prepared')
  return config
}

describe('doctor: disk encryption', () => {
  interface Call {
    file: string
    args: readonly string[]
  }
  /** A runner that records each call and answers from a script, one entry per call. */
  function fakeRunner(...answers: (string | Error | { code: number; stdout: string })[]) {
    const calls: Call[] = []
    const runCommand: RunCommand = (file, args) => {
      calls.push({ file, args })
      const a = answers.shift() ?? new Error('no scripted answer')
      if (a instanceof Error) return Promise.reject(a)
      return Promise.resolve(
        typeof a === 'string' ? { code: 0, stdout: a, stderr: '' } : { ...a, stderr: '' },
      )
    }
    return { calls, runCommand }
  }
  const failure = (props: object) => Object.assign(new Error('synthetic failure'), props)
  const disk = async (fake: ReturnType<typeof fakeRunner>, at = 'Z:\\Example Portal\\home') => {
    const checks = await doctor(testConfig(at), {
      plugins: [examplePlugin],
      nodeVersion: '26.13.0',
      platform: 'win32',
      env: { SystemRoot: 'Z:\\Zorbulon' },
      runCommand: fake.runCommand,
    })
    return checks.find((c) => c.name === 'Disk encryption')
  }
  const allowed = diskProbeCommands('Z:', 'Z:\\Zorbulon')
  const onlyStatusCommands = (calls: Call[]) => {
    for (const c of calls) expect(allowed).toContainEqual({ file: c.file, args: [...c.args] })
  }
  const manageBde = (state: string) =>
    `Volume Z: [Zorbulon]\n    Conversion Status:    Fully Encrypted\n    Protection Status:    Protection ${state}\n`

  it('reads the shell property first, without admin: 1, 3 and 5 are on, 2 is off', async () => {
    for (const [value, detail] of [
      ['1\r\n', /^BitLocker on$/],
      ['3', /^BitLocker on$/],
      ['5', /^BitLocker on$/],
      ['2\r\n', /^BitLocker off: see docs/],
    ] as const) {
      const fake = fakeRunner(value)
      expect(await disk(fake)).toMatchObject({ detail })
      expect(fake.calls).toEqual([allowed[0]])
    }
  })

  it('asks the admin probes when the property cannot tell', async () => {
    for (const value of ['0', '', '4', '12', 'Zorbulon']) {
      const fake = fakeRunner(value, manageBde('Off'))
      expect(await disk(fake)).toMatchObject({ level: 'warn', detail: /^BitLocker off: see docs/ })
      expect(fake.calls).toEqual([allowed[0], allowed[1]])
    }
  })

  it('is ok when manage-bde says protection is on, and warns when it is off', async () => {
    const on = fakeRunner('0', manageBde('On'))
    expect(await disk(on)).toEqual({ name: 'Disk encryption', level: 'ok', detail: 'BitLocker on' })
    const off = fakeRunner('0', manageBde('Off'))
    expect(await disk(off)).toMatchObject({ level: 'warn', detail: /^BitLocker off: see docs/ })
  })

  it('falls back to the WMI status when manage-bde is missing, and keeps only the state', async () => {
    const fake = fakeRunner('0', failure({ code: 'ENOENT' }), '1\r\n')
    expect(await disk(fake)).toMatchObject({ level: 'ok', detail: 'BitLocker on' })
    expect(fake.calls).toEqual(allowed)
  })

  it('warns, never fails, when the runner fails, is denied or times out', async () => {
    const missing = failure({ code: 'ENOENT' })
    const killed = failure({ killed: true })
    const denied = { code: 1, stdout: 'Access denied' }
    const cases: [ReturnType<typeof fakeRunner>, RegExp][] = [
      [fakeRunner(missing, missing, missing), /tool is missing/],
      [fakeRunner('0', killed, killed), /timed out/],
      [fakeRunner(denied, denied, denied), /access denied/],
      [fakeRunner('Zorbulon', 'Zorbulon says hello', 'Zorbulon'), /unreadable answer/],
    ]
    for (const [fake, reason] of cases) {
      const check = await disk(fake)
      expect(check?.level).toBe('warn')
      expect(check?.detail).toMatch(reason)
      expect(check?.detail).not.toMatch(/Zorbulon/)
      expect(fake.calls).toHaveLength(3)
      onlyStatusCommands(fake.calls)
    }
  })

  it('keeps the most telling reason: access denied beats a later time-out', async () => {
    const denied = { code: 1, stdout: 'Access denied' }
    const killed = failure({ killed: true })
    const missing = failure({ code: 'ENOENT' })
    for (const answers of [
      [denied, killed, killed],
      [killed, denied, missing],
      ['0', killed, denied],
    ]) {
      expect(await disk(fakeRunner(...answers))).toMatchObject({
        detail: 'cannot tell (access denied): see docs/backups.md',
      })
    }
    expect(await disk(fakeRunner(killed, missing, '0'))).toMatchObject({ detail: /timed out/ })
  })

  it('puts nothing but one letter and a colon into the fixed command text', () => {
    for (const bad of ["Z:') ; Remove-Item Zorbulon ; ('", 'Z:\\', 'ZZ:', '', ':', 'Z:"']) {
      expect(diskProbeCommands(bad, 'Z:\\Zorbulon')).toEqual([])
    }
    const text = (drive: string) =>
      JSON.stringify(diskProbeCommands(drive, 'Q:\\Zorbulon')).replaceAll(drive, '<drive>')
    expect(text('Y:')).toBe(text('Z:'))
  })

  it('never runs anything but the read-only status commands', async () => {
    const fakes = [
      fakeRunner('1'),
      fakeRunner('0', manageBde('On')),
      fakeRunner('0', failure({ code: 'EPERM' }), '0'),
      fakeRunner(failure({ killed: true }), failure({ killed: true }), failure({ code: 'ENOENT' })),
    ]
    for (const fake of fakes) await disk(fake)
    const calls = fakes.flatMap((f) => f.calls)
    expect(calls.length).toBeGreaterThan(0)
    onlyStatusCommands(calls)
    const text = JSON.stringify(calls)
    for (const word of ['-on', '-protectors', 'Enable-BitLocker', '-unlock', 'RecoveryPassword']) {
      expect(text).not.toContain(word)
    }
  })

  it('spawns nothing off Windows or without a drive letter', async () => {
    const fake = fakeRunner()
    const linux = await doctor(testConfig(home), { platform: 'linux', runCommand: fake.runCommand })
    expect(linux.find((c) => c.name === 'Disk encryption')?.detail).toMatch(/not Windows/)
    expect(await disk(fake, '\\\\server\\share\\home')).toMatchObject({ detail: /no drive letter/ })
    expect(fake.calls).toEqual([])
  })
})

describe('doctor', () => {
  it('identifies the real and other homes in the data home line', async () => {
    const real = loadConfig({ LOCALAPPDATA: home })
    const other = loadConfig({ LOCALAPPDATA: home, SILAS_HOME: join(home, '.dev-home') })
    expect(detail(await run(real), 'Data home')).toContain(
      `${join(home, DEFAULT_HOME_DIR)} (real home)`,
    )
    expect(detail(await run(other), 'Data home')).toContain('.dev-home (other home)')
  })

  it('only warns about a home core has never used, and creates nothing', async () => {
    const fresh = join(home, 'fresh')
    const checks = await run(testConfig(fresh))
    expect(levels(checks)).toEqual({
      Node: 'ok',
      Build: 'ok',
      Plugins: 'ok',
      'Data home': 'warn',
      Database: 'warn',
      'Disk encryption': 'warn',
      'Master key': 'warn',
      Core: 'warn',
    })
    expect(detail(checks, 'Build')).toBe('dev (run from source)')
    // Still nothing there afterwards. With every plugin, the doctor also lists experimental ones (ring).
    expect(await doctor(testConfig(fresh), { platform: 'linux' })).toHaveLength(9)
    await expect(import('node:fs/promises').then((fs) => fs.stat(fresh))).rejects.toThrow()
  })

  it('is green for a home in use, with core running', async () => {
    const config = await preparedHome()
    core = await startCore(config, { stdout: false, plugins: [examplePlugin] })
    // A backup folder and a fresh backup in it (ADR-0021); without them the doctor warns.
    const folder = join(home, 'offsite')
    await mkdir(folder)
    await writeFolder(core.db, folder)
    const key = await fileProvider(core.paths.devMasterKey).loadKey()
    if (key === null) throw new Error('no key')
    await runBackup({ db: core.db, paths: core.paths, key, log: silentLogger() }, 'manual')
    // As "cli recovery-key export" records it (it shows the key only on a terminal).
    await writeExported(core.db, { at: new Date().toISOString(), keyId: keyIdOf(key) })
    const checks = await run(config)
    // The disk can't be told off Windows; its own tests cover it.
    const notOk = checks.filter((c) => c.level !== 'ok' && c.name !== 'Disk encryption')
    expect(notOk).toEqual([])
    expect(detail(checks, 'Backups')).toMatch(/^last good: manual, 0 minutes old, /)
    expect(detail(checks, 'Core')).toMatch(new RegExp(`port ${String(core.port)}`))
    expect(detail(checks, 'Database')).toMatch(/migrations applied/)
    expect(detail(checks, 'Plugin files')).toBe('none yet')

    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4])
    await core.plugins.context('example', new AbortController().signal).blobs.put(bytes)
    expect(detail(await run(config), 'Plugin files')).toMatch(/^1 from 1 plugins, 0\.0 MB, in /)
  })

  it('says what each portal needs set up, from its own secrets (#206)', async () => {
    const step = 'Store the sensor key with `cli secrets set sensor.key`.'
    const sensor = definePlugin({
      manifest: defineManifest({
        id: 'sensor',
        name: 'Sensor',
        version: '0.1.0',
        description: 'A room sensor.',
        apiVersion: 1,
      }),
      status: async (ctx) => ((await ctx.secrets.has('key')) ? READY : needsSetup(step)),
    })
    const config = testConfig(home)
    const started = await startCore(config, { stdout: false, plugins: [examplePlugin, sensor] })
    await started.stop('prepared')
    const check = async () =>
      (
        await doctor(config, {
          plugins: [examplePlugin, sensor],
          nodeVersion: '26.13.0',
          platform: 'linux',
        })
      ).filter((c) => c.name.startsWith('Portal '))
    // Only the portals on in the home: the example is dev-only, so off.
    expect(await check()).toEqual([
      { name: 'Portal sensor', level: 'warn', detail: `needs setup: ${step}` },
    ])
    await setSecret(config, 'sensor.key', ['synthetic', 'sensor', 'value'].join('-'))
    expect(await check()).toEqual([{ name: 'Portal sensor', level: 'ok', detail: 'ready' }])
  })

  it('warns about a missing export folder', async () => {
    const config = await preparedHome()
    const db = openDatabase(resolvePaths(home).db)
    const profile = await ProfileStore.open(db, silentLogger())
    await profile.update({ exportFolders: [join(home, 'no-such-folder')] })
    db.close()
    const checks = await doctor(config, {
      plugins: [examplePlugin],
      nodeVersion: '26.13.0',
      platform: 'linux',
    })
    expect(levels(checks)['Export folders']).toBe('warn')
  })

  it('warns when core isn’t running, the profile isn’t saved or no Claude key is stored', async () => {
    const config = testConfig(home)
    const started = await startCore(config, { stdout: false, plugins: [examplePlugin] })
    await started.stop('prepared')
    const checks = await run({ ...config, aiClient: 'anthropic' })
    expect(levels(checks)).toMatchObject({
      Core: 'warn',
      'Owner profile': 'warn',
      Claude: 'warn',
    })
    expect(detail(checks, 'Claude')).toMatch(/anthropic\.dev-api-key/)
  })

  it('fails on a wrong Node, a newer database, or secrets without their key', async () => {
    const config = await preparedHome()
    expect(levels(await doctor(config, { nodeVersion: '25.2.0', platform: 'linux' })).Node).toBe(
      'fail',
    )
    expect(levels(await doctor(config, { nodeVersion: '27.0.0', platform: 'linux' })).Node).toBe(
      'fail',
    )

    const paths = resolvePaths(home)
    const db = openDatabase(paths.db)
    db.sqlite
      .prepare("INSERT INTO secrets (name, nonce, ciphertext, updated_at) VALUES ('x', ?, ?, '')")
      .run(Buffer.alloc(12), Buffer.alloc(16))
    db.sqlite
      .prepare("INSERT INTO _migrations VALUES ('core', '99991231000000_future', 'x', '')")
      .run()
    db.close()
    await rm(paths.devMasterKey)
    const checks = await run(config)
    expect(levels(checks)).toMatchObject({ Database: 'fail', 'Master key': 'fail' })
    expect(detail(checks, 'Database')).toMatch(/newer version/)
    expect(detail(checks, 'Master key')).toMatch(/1 secrets need it/)
  })
})

describe('doctor: database size (#1150)', () => {
  it('warns on a long table with no index besides its key, and is ok once it has one', async () => {
    const config = await preparedHome()
    const db = openDatabase(resolvePaths(home).db)
    db.sqlite.exec(`
      CREATE TABLE example_log (id INTEGER PRIMARY KEY, reading INTEGER);
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 100001)
        INSERT INTO example_log (reading) SELECT i FROM n;
    `)
    db.close()
    let checks = await run(config)
    expect(levels(checks)['Database size']).toBe('warn')
    expect(detail(checks, 'Database size')).toMatch(
      /example_log has 100,001 rows and no index besides its key/,
    )

    const again = openDatabase(resolvePaths(home).db)
    again.sqlite.exec('CREATE INDEX example_log_reading ON example_log (reading)')
    again.close()
    checks = await run(config)
    expect(levels(checks)['Database size']).toBe('ok')
    expect(detail(checks, 'Database size')).toMatch(/MB, WAL [\d.]+ MB; largest portal example: /)
  })

  it('fails when quick_check reports a problem', async () => {
    const config = await preparedHome()
    const checks = await doctor(config, {
      plugins: [examplePlugin],
      nodeVersion: '26.13.0',
      platform: 'linux',
      quickCheck: () => ['*** in database main ***\nPage 7: btree page is damaged'],
    })
    expect(levels(checks)['Database size']).toBe('fail')
    expect(detail(checks, 'Database size')).toMatch(/quick_check found 1 problem/)
    expect(levels(await run(config))['Database size']).toBe('ok')
  })
})

describe('doctor: plain copies (#1151)', () => {
  it('agrees with the pruning: quiet on what it keeps, warns on what it already marks to go (#1207)', async () => {
    const config = await preparedHome()
    const { backups } = resolvePaths(home)
    const NOW = new Date(Date.UTC(2030, 5, 15, 12))
    const check = async () => {
      const checks = await doctor(config, {
        plugins: [examplePlugin],
        nodeVersion: '26.13.0',
        platform: 'linux',
        now: () => NOW,
      })
      return { level: levels(checks)['Plain copies'], text: detail(checks, 'Plain copies') ?? '' }
    }
    /** `n` days before NOW, with an hour so two kinds never share a name. */
    const ago = (n: number, hour = 0) => new Date(NOW.getTime() - n * 86_400_000 - hour * 3_600_000)
    /** The backups folder holding only these plain copies (synthetic bytes). */
    const only = async (names: string[]) => {
      await rm(backups, { recursive: true, force: true })
      await mkdir(backups)
      await Promise.all(names.map((n) => writeFile(join(backups, n), 'synthetic')))
    }
    const copies = (kind: Parameters<typeof backupFileName>[0], n: number, from = 1, hour = 0) =>
      Array.from({ length: n }, (_, i) => backupFileName(kind, ago(from + i, hour)))

    // Each kind's newest copies, all inside 30 days: 21 copies, every one of which the pruning
    // keeps. The old fixed limit of 20 warned here.
    await only([
      ...copies('daily', 7),
      ...copies('weekly', 4, 1, 1),
      ...copies('premigrate', 5, 1, 2),
      ...copies('install', 5, 1, 3),
    ])
    let r = await check()
    expect(r.level).toBe('ok')
    expect(r.text).toMatch(/^21 in /)

    // One daily copy over 30 days old, alone: the aging already marks it to go.
    await only(copies('daily', 1, 31))
    r = await check()
    expect(r.level).toBe('warn')
    expect(r.text).toMatch(
      /^1 in the data home's backups folder, .*: 1 is past what the pruning keeps/,
    )
    expect(r.text).not.toMatch(/manual/)

    // An install copy is never aged: one 90 days old among the newest 5 stays quiet.
    await only(copies('install', 1, 90))
    expect((await check()).level).toBe('ok')

    // Eight recent daily copies: the oldest is past the newest 7.
    await only(copies('daily', 8))
    expect((await check()).text).toMatch(/: 1 is past what the pruning keeps/)

    // Manual copies, which nothing removes, past the count the pruning keeps: named.
    await only([...copies('daily', 6), ...copies('manual', 16, 1, 1)])
    r = await check()
    expect(r.level).toBe('warn')
    expect(r.text).toMatch(
      /: past 21 copies or 500 MB\. 16 are manual copies, which nothing removes/,
    )
  })
})

describe('doctor and the live poller (#195)', () => {
  /** A prepared home with Telegram on and a chat, as the owner's would be. */
  async function telegramHome(): Promise<Config> {
    const config = await preparedHome()
    const db = openDatabase(resolvePaths(home).db)
    await new TelegramStore(db).update({ mode: 'on', chatId: 4242 })
    db.close()
    return config
  }

  /** Starts core with a fake bot whose polls fail with `code`, and waits for the poller to say. */
  async function coreFailing(config: Config, code: number, state: string): Promise<void> {
    const client = new FakeTelegramClient()
    client.outage = (method) =>
      method === 'getUpdates' ? new TelegramError(method, code, 'synthetic') : undefined
    core = await startCore(config, {
      stdout: false,
      plugins: [examplePlugin],
      telegramClient: client,
    })
    await vi.waitFor(() => {
      expect(core?.telegram.status().state).toBe(state)
    })
  }

  it('shows ✗ with the cause for a conflicted, unauthorised or stopped poller', async () => {
    const config = await telegramHome()

    await coreFailing(config, 409, 'conflict')
    let checks = await run(config)
    expect(levels(checks).Telegram).toBe('fail')
    expect(detail(checks, 'Telegram')).toMatch(/conflict: another poller is using this bot token/)
    expect(levels(checks).Core).toBe('ok')
    await core?.stop('next')

    await coreFailing(config, 401, 'unauthorized')
    checks = await run(config)
    expect(levels(checks).Telegram).toBe('fail')
    expect(detail(checks, 'Telegram')).toMatch(/unauthorized: Telegram refused/)
    await core?.stop('next')

    core = await startCore(config, {
      stdout: false,
      plugins: [examplePlugin],
      telegramClient: new FakeTelegramClient(),
    })
    expect(detail(await run(config), 'Telegram')).toMatch(/polling/)
    await core.telegram.stop()
    checks = await run(config)
    expect(levels(checks).Telegram).toBe('fail')
    expect(detail(checks, 'Telegram')).toMatch(/stopped: core isn't polling/)
  })

  it('checks the token with getMe when no core runs, and never polls', async () => {
    const config = await telegramHome()
    const client = new FakeTelegramClient()
    const opts = {
      plugins: [examplePlugin],
      nodeVersion: '26.13.0',
      platform: 'linux' as const,
      telegramClient: client,
    }
    let checks = await doctor(config, opts)
    expect(levels(checks).Telegram).toBe('ok')
    expect(detail(checks, 'Telegram')).toMatch(/token works \(@fake_test_bot\)/)

    client.fail('getMe', 401, 'Unauthorized')
    checks = await doctor(config, opts)
    expect(levels(checks).Telegram).toBe('fail')
    expect(detail(checks, 'Telegram')).toMatch(/refused the token \(401\)/)
    expect(client.calls.map((c) => c.method)).toEqual(['getMe', 'getMe'])
  })
})

describe('cli secrets', () => {
  it('needs a database first', async () => {
    await expect(listSecrets(testConfig(join(home, 'fresh')))).rejects.toThrow(CliError)
  })

  it('stores a secret from stdin and lists its name, never its value', async () => {
    const config = await preparedHome()
    // Assembled at runtime so no secret-shaped string sits in the repo.
    const value = ['synthetic', 'dev', 'key'].join('-')
    await expect(setSecret(config, 'anthropic.dev-api-key', ' \n')).rejects.toThrow(/No value/)
    await expect(setSecret(config, 'Bad Name', value)).rejects.toThrow(CliError)

    const stored = await setSecret(config, 'anthropic.dev-api-key', `${value}\r\n`)
    expect(stored.name).toBe('anthropic.dev-api-key')
    const listed = await listSecrets(config)
    expect(listed.map((s) => s.name)).toEqual(['anthropic.dev-api-key'])
    expect(JSON.stringify(listed)).not.toContain('synthetic')

    const checks = await run({ ...config, aiClient: 'anthropic' })
    expect(levels(checks).Claude).toBe('ok')
  })
})

describe('doctor: browser link (ADR-0052)', () => {
  it('names the drawn sites, and warns when the browser runs an older extension', async () => {
    const config = await preparedHome()
    const db = openDatabase(resolvePaths(home).db)
    await (await TokenRegistry.open(db, new Scrubber())).create('browser-link', [BROWSER])
    await writeSeen(db, {
      at: '2026-01-01T09:00:00.000Z',
      version: '0.1.0',
      protocol: 2,
      allowed: ['shop.example.com'],
      drawn: ['shop.example.com'],
      paused: false,
    })
    db.close()
    const staged = join(home, 'staged-extension')
    await mkdir(staged)
    await writeFile(join(staged, 'manifest.json'), JSON.stringify({ version: '0.2.0' }))
    const opts = { plugins: [examplePlugin], nodeVersion: '26.13.0', platform: 'linux' as const }
    const old = await doctor(config, { ...opts, stagedExtension: staged })
    expect(levels(old)['Browser link']).toBe('warn')
    expect(detail(old, 'Browser link')).toMatch(/drawn pages on shop.example.com.*press Reload/)
    const current = await doctor(config, { ...opts, stagedExtension: null })
    expect(levels(current)['Browser link']).toBe('ok')
    expect(detail(current, 'Browser link')).toMatch(/reads drawn pages on shop.example.com$/)
    // The owner paused it (#1031): nothing is read until they resume it there.
    const again = openDatabase(resolvePaths(home).db)
    await writeSeen(again, {
      at: '2026-01-01T09:05:00.000Z',
      version: '0.2.0',
      protocol: 3,
      allowed: ['shop.example.com'],
      drawn: ['shop.example.com'],
      paused: true,
    })
    again.close()
    const paused = await doctor(config, { ...opts, stagedExtension: null })
    expect(levels(paused)['Browser link']).toBe('warn')
    expect(detail(paused, 'Browser link')).toMatch(
      /paused in the extension: press Resume reading there/,
    )
    // The third switch (ADR-0054): the sites acting is on for.
    const acting = openDatabase(resolvePaths(home).db)
    await writeSeen(acting, {
      at: '2026-01-01T09:10:00.000Z',
      version: '0.4.0',
      protocol: 4,
      allowed: ['shop.example.com'],
      drawn: ['shop.example.com'],
      acting: ['shop.example.com'],
      paused: false,
    })
    acting.close()
    const acts = await doctor(config, { ...opts, stagedExtension: null })
    expect(detail(acts, 'Browser link')).toMatch(/clicks and types on shop.example.com$/)
  })
})
