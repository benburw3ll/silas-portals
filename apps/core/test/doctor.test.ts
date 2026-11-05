import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { definePlugin } from '@widgetbutler/sdk'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Config } from '../src/config.ts'
import { startCore, type RunningCore } from '../src/core.ts'
import { openDatabase } from '../src/db/client.ts'
import { doctor, type Check } from '../src/ops/doctor.ts'
import { CliError } from '../src/ops/database.ts'
import { setPluginMode } from '../src/ops/plugins.ts'
import { exportRingToken, importSecrets, listSecrets } from '../src/ops/secrets.ts'
import { resolvePaths } from '../src/paths.ts'
import { saveMode } from '../src/plugins/modes.ts'
import { ProfileStore } from '../src/profile/store.ts'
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
const run = (config: Config) => doctor(config, { plugins: [examplePlugin], nodeVersion: '26.13.0' })

/** Starts core once so the home has a database, a key and a saved profile, then stops it. */
async function preparedHome(overrides: Partial<Config> = {}): Promise<Config> {
  const config = testConfig(home, overrides)
  const started = await startCore(config, { stdout: false, plugins: [examplePlugin] })
  await started.profile.update({ timeZone: 'UTC' })
  await started.stop('prepared')
  return config
}

describe('doctor', () => {
  it('only warns about a home core has never used, and creates nothing', async () => {
    const fresh = join(home, 'fresh')
    const checks = await run(testConfig(fresh))
    expect(levels(checks)).toEqual({
      Node: 'ok',
      Plugins: 'ok',
      'Data home': 'warn',
      Database: 'warn',
      'Master key': 'warn',
      Core: 'warn',
    })
    // Still nothing there afterwards. With every plugin, the doctor also lists experimental ones (ring).
    expect(await doctor(testConfig(fresh))).toHaveLength(7)
    await expect(import('node:fs/promises').then((fs) => fs.stat(fresh))).rejects.toThrow()
  })

  it('is green for a home in use, with core running', async () => {
    const config = await preparedHome()
    core = await startCore(config, { stdout: false, plugins: [examplePlugin] })
    const checks = await run(config)
    expect(checks.filter((c) => c.level !== 'ok')).toEqual([])
    expect(detail(checks, 'Core')).toMatch(new RegExp(`port ${String(core.port)}`))
    expect(detail(checks, 'Database')).toMatch(/migrations applied/)
    expect(detail(checks, 'Plugin files')).toBe('none yet')

    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4])
    await core.plugins.context('example', new AbortController().signal).blobs.put(bytes)
    expect(detail(await run(config), 'Plugin files')).toMatch(/^1 from 1 plugins, 0\.0 MB, in /)
  })

  it('warns about a missing export folder only once a cut-over plugin exports there', async () => {
    const config = await preparedHome()
    const db = openDatabase(resolvePaths(home).db)
    const profile = await ProfileStore.open(db, silentLogger())
    await profile.update({ exportFolders: [join(home, 'no-such-folder')] })
    db.close()
    const port = definePlugin({
      manifest: {
        ...examplePlugin.manifest,
        id: 'port',
        devOnly: false,
        replaces: { widget: 'port', actions: ['port_x'] },
      },
    })
    const withPort = () =>
      doctor(config, { plugins: [examplePlugin, port], nodeVersion: '26.13.0' })
    expect(levels(await withPort())['Export folders']).toBe('ok')
    await setPluginMode(config, 'port', 'write', [port])
    const checks = await withPort()
    expect(levels(checks)['Export folders']).toBe('warn')
    expect(detail(checks, 'Plugin modes')).toMatch(/^port write/)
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
    expect(levels(await doctor(config, { nodeVersion: '25.2.0' })).Node).toBe('fail')
    expect(levels(await doctor(config, { nodeVersion: '27.0.0' })).Node).toBe('fail')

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

  it('checks the v0.1 checkout and hub when a legacy root is set', async () => {
    const legacy = join(home, 'legacy')
    await mkdir(join(legacy, 'hub'), { recursive: true })
    const config = await preparedHome({ legacyRoot: legacy })
    const missingConfig = await run(config)
    expect(levels(missingConfig)['v0.1 checkout']).toBe('fail')

    await writeFile(
      join(legacy, 'hub', 'ai-config.json'),
      JSON.stringify({
        default_model: 'claude-sonnet-5-5',
        caps: { daily_usd: 1, monthly_usd: 5, total_usd: 5 },
        prices_per_million_usd: {},
      }),
    )
    const checks = await run(config)
    expect(levels(checks)).toMatchObject({ 'v0.1 checkout': 'ok', 'v0.1 hub': 'warn' })
  })
})

describe('cli secrets', () => {
  it('needs a database first', async () => {
    await expect(listSecrets(testConfig(join(home, 'fresh')))).rejects.toThrow(CliError)
  })

  it('imports v0.1’s secrets and lists their names, never values', async () => {
    const legacy = join(home, 'legacy')
    await mkdir(join(legacy, 'secrets'), { recursive: true })
    // Assembled at runtime so no secret-shaped string sits in the repo.
    await writeFile(
      join(legacy, 'secrets', 'anthropic-dev.key'),
      ['synthetic', 'dev', 'key'].join('-'),
    )
    const config = await preparedHome({ legacyRoot: legacy })

    const reports = await importSecrets(config, { overwrite: false, withTelegram: false })
    expect(reports.find((r) => r.name === 'anthropic.dev-api-key')?.status).toBe('imported')
    expect(
      (await importSecrets(config, { overwrite: false, withTelegram: false })).find(
        (r) => r.name === 'anthropic.dev-api-key',
      )?.status,
    ).toBe('exists')
    const names = (await listSecrets(config)).map((s) => s.name)
    expect(names).toEqual(['anthropic.dev-api-key'])
    expect(JSON.stringify(await listSecrets(config))).not.toContain('synthetic')

    const checks = await run({ ...config, aiClient: 'anthropic' })
    expect(levels(checks).Claude).toBe('ok')
  })

  it('needs a legacy root to import from', async () => {
    const config = await preparedHome()
    await expect(importSecrets(config, { overwrite: false, withTelegram: false })).rejects.toThrow(
      /WIDGETBUTLER_LEGACY_ROOT/,
    )
  })

  it('moves Ring’s token in at the cutover, and back out only once Ring is in shadow mode again', async () => {
    const legacy = join(home, 'legacy')
    await mkdir(join(legacy, 'secrets'), { recursive: true })
    await mkdir(join(legacy, 'data'), { recursive: true })
    const refreshToken = ['synthetic', 'ring', 'refresh'].join('-')
    const file = join(legacy, 'secrets', 'ring-token.json')
    await writeFile(file, JSON.stringify({ refreshToken, updatedAt: '2026-03-10T15:00:00.000Z' }))
    await writeFile(
      join(legacy, 'data', 'hub-state.json'),
      JSON.stringify({ stopped: { ring: true, ringserver: true } }),
    )
    const config = await preparedHome({ legacyRoot: legacy })
    const opts = { overwrite: false, withTelegram: false }

    // Not without the flag; with it, moved in and v0.1's file renamed.
    expect((await importSecrets(config, opts)).map((r) => r.name)).not.toContain('ring.token')
    const imported = await importSecrets(config, { ...opts, withRingToken: true })
    expect(imported.find((r) => r.name === 'ring.token')?.status).toBe('imported')
    expect(JSON.stringify(imported)).not.toContain(refreshToken)
    await expect(readFile(file)).rejects.toThrow()

    // Cut over: the token stays in core.
    await saveRingMode(config, 'write')
    expect(await exportRingToken(config)).toMatchObject({ status: 'write-mode' })
    await expect(readFile(file)).rejects.toThrow()

    // Rolled back: v0.1 gets it back in its own format, beside the .migrated copy.
    await saveRingMode(config, 'shadow')
    const exported = await exportRingToken(config)
    expect(exported).toEqual({ name: 'ring.token', file: 'ring-token.json', status: 'exported' })
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ refreshToken })
    expect(await readFile(`${file}.migrated`, 'utf8')).toContain(refreshToken)
    expect((await exportRingToken(config)).status).toBe('exists')
  })
})

/** Saves the Ring plugin's mode, as `cli plugins mode ring` does once the plugin exists. */
async function saveRingMode(config: Config, mode: 'shadow' | 'write') {
  const db = openDatabase(resolvePaths(config.home).db)
  try {
    await saveMode(db, 'ring', mode)
  } finally {
    db.close()
  }
}
