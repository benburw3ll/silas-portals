import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { APP_ORIGINS, CONFIG_FILE, ConfigError, isRealHome, loadConfig } from '../src/config.ts'

// Built from the temp folder so they are absolute on every OS (CI runs on Linux).
const BASE = tmpdir()
const HOME = join(BASE, 'wb-test-home')

describe('loadConfig', () => {
  it('uses SILAS_HOME and safe defaults', () => {
    const c = loadConfig({ SILAS_HOME: HOME })
    expect(c).toEqual({
      home: HOME,
      localAppData: null,
      port: 0,
      logLevel: 'info',
      logRetentionDays: 14,
      lifeline: 'none',
      allowedOrigins: APP_ORIGINS,
      keyProvider: 'keyring',
      bootstrapToken: null,
      devPlugins: false,
      aiClient: 'anthropic',
      aiKey: 'live',
      telegramClient: 'telegram',
      devOverrides: [],
      realHome: false,
      telegramKey: 'live',
      switchSettleMs: 3_000,
      syntheticPortals: 0,
      screens: null,
    })
  })

  it('picks the fake Telegram client or the dev bot only when asked', () => {
    const c = loadConfig({
      SILAS_HOME: HOME,
      SILAS_TELEGRAM_CLIENT: 'fake',
      SILAS_TELEGRAM_KEY: 'dev',
    })
    expect([c.telegramClient, c.telegramKey]).toEqual(['fake', 'dev'])
    expect(() => loadConfig({ SILAS_HOME: HOME, SILAS_TELEGRAM_KEY: 'x' })).toThrow(
      /SILAS_TELEGRAM_KEY/,
    )
  })

  it('picks the fake AI client or the dev key only when asked', () => {
    const c = loadConfig({
      SILAS_HOME: HOME,
      SILAS_AI_CLIENT: 'fake',
      SILAS_AI_KEY: 'dev',
    })
    expect([c.aiClient, c.aiKey]).toEqual(['fake', 'dev'])
    expect(() => loadConfig({ SILAS_HOME: HOME, SILAS_AI_CLIENT: 'openai' })).toThrow(
      /SILAS_AI_CLIENT/,
    )
  })

  it('loads dev-only plugins only when asked', () => {
    const dev = (v: string) => loadConfig({ SILAS_HOME: HOME, SILAS_DEV_PLUGINS: v })
    expect([dev('1').devPlugins, dev('true').devPlugins, dev('0').devPlugins]).toEqual([
      true,
      true,
      false,
    ])
    expect(() => dev('yes')).toThrow(/SILAS_DEV_PLUGINS/)
  })

  it('accepts a bootstrap token only if it is long enough', () => {
    const token = 'b'.repeat(43)
    expect(loadConfig({ SILAS_HOME: HOME, SILAS_BOOTSTRAP_TOKEN: token }).bootstrapToken).toBe(
      token,
    )
    expect(() => loadConfig({ SILAS_HOME: HOME, SILAS_BOOTSTRAP_TOKEN: 'short' })).toThrow(
      /SILAS_BOOTSTRAP_TOKEN/,
    )
  })

  it('lets dev and tests keep the master key in a file', () => {
    expect(loadConfig({ SILAS_HOME: HOME, SILAS_KEY_PROVIDER: 'file' }).keyProvider).toBe('file')
    expect(() => loadConfig({ SILAS_HOME: HOME, SILAS_KEY_PROVIDER: 'vault' })).toThrow(
      /SILAS_KEY_PROVIDER/,
    )
  })

  it('falls back to LOCALAPPDATA\\SilasPortals', () => {
    expect(loadConfig({ LOCALAPPDATA: join(BASE, 'AppData') }).home).toBe(
      join(BASE, 'AppData', 'SilasPortals'),
    )
  })

  it('refuses to guess a home', () => {
    expect(() => loadConfig({})).toThrow(ConfigError)
  })

  it('requires an absolute home, and has no v0.1 checkout any more', () => {
    expect(() => loadConfig({ SILAS_HOME: 'relative\\home' })).toThrow(/absolute/)
    expect(loadConfig({ SILAS_HOME: HOME })).not.toHaveProperty('legacyRoot')
  })

  it('parses port, log level and lifeline', () => {
    const c = loadConfig({
      SILAS_HOME: HOME,
      SILAS_PORT: '43210',
      SILAS_LOG_LEVEL: 'debug',
      SILAS_LIFELINE: 'stdin',
    })
    expect(c).toMatchObject({ port: 43210, logLevel: 'debug', lifeline: 'stdin' })
  })

  it('rejects bad values with a readable message', () => {
    expect(() => loadConfig({ SILAS_HOME: HOME, SILAS_PORT: '70000' })).toThrow(/SILAS_PORT/)
    expect(() => loadConfig({ SILAS_HOME: HOME, SILAS_LOG_LEVEL: 'loud' })).toThrow(
      /SILAS_LOG_LEVEL/,
    )
  })

  it('accepts loopback dev origins only', () => {
    const c = loadConfig({
      SILAS_HOME: HOME,
      SILAS_DEV_ORIGINS: 'http://localhost:5173, http://127.0.0.1:5174',
    })
    expect(c.allowedOrigins).toEqual([
      ...APP_ORIGINS,
      'http://localhost:5173',
      'http://127.0.0.1:5174',
    ])
    for (const bad of ['https://evil.test', 'http://localhost:5173/path', 'not a url']) {
      expect(() => loadConfig({ SILAS_HOME: HOME, SILAS_DEV_ORIGINS: bad })).toThrow(
        /SILAS_DEV_ORIGINS/,
      )
    }
  })
})

describe('dev-only settings on the real data home', () => {
  let localAppData: string
  let realHome: string
  beforeEach(() => {
    localAppData = mkdtempSync(join(tmpdir(), 'silas-config-appdata-'))
    realHome = join(localAppData, 'SilasPortals')
  })
  afterEach(() => {
    rmSync(localAppData, { recursive: true, force: true })
  })

  const devSettings = {
    SILAS_KEY_PROVIDER: 'file',
    SILAS_DEV_ORIGINS: 'http://localhost:5173',
    SILAS_AI_CLIENT: 'fake',
    SILAS_TELEGRAM_CLIENT: 'fake',
  }

  it.each(Object.entries(devSettings))('refuses %s on the real home', (name, value) => {
    const env = { LOCALAPPDATA: localAppData, SILAS_HOME: realHome, [name]: value }
    expect(() => loadConfig(env)).toThrow(ConfigError)
    expect(() => loadConfig(env)).toThrow(new RegExp(name))
    expect(() => loadConfig(env)).toThrow(/dev-only, refused on the real data home/)
  })

  it('refuses every variable together, including a case change or trailing separator', () => {
    for (const home of [realHome, realHome.toUpperCase(), `${realHome}${sep}`]) {
      expect(isRealHome(home, localAppData)).toBe(true)
      expect(() =>
        loadConfig({ LOCALAPPDATA: localAppData, SILAS_HOME: home, ...devSettings }),
      ).toThrow(/SILAS_KEY_PROVIDER, SILAS_DEV_ORIGINS, SILAS_AI_CLIENT, SILAS_TELEGRAM_CLIENT/)
    }
    expect(isRealHome(realHome, null)).toBe(false)
    expect(isRealHome(join(localAppData, 'other'), localAppData)).toBe(false)
  })

  it('refuses synthetic portals on the real home even with SILAS_DEV=1, and allows 0 to 30 elsewhere (#395)', () => {
    for (const env of [
      { LOCALAPPDATA: localAppData, SILAS_SYNTHETIC_PORTALS: '11' },
      { LOCALAPPDATA: localAppData, SILAS_HOME: `${realHome}${sep}`, SILAS_SYNTHETIC_PORTALS: '1' },
      { LOCALAPPDATA: localAppData, SILAS_DEV: '1', SILAS_SYNTHETIC_PORTALS: '11' },
    ]) {
      expect(() => loadConfig(env)).toThrow(/SILAS_SYNTHETIC_PORTALS: dev-only, refused/)
    }
    expect(loadConfig({ LOCALAPPDATA: localAppData }).syntheticPortals).toBe(0)
    // Only the real home sets up this machine's Tailscale (#1515).
    expect(loadConfig({ LOCALAPPDATA: localAppData }).realHome).toBe(true)
    const devHome = join(localAppData, 'dev-home')
    for (const n of [0, 11, 30]) {
      const c = loadConfig({ SILAS_HOME: devHome, SILAS_SYNTHETIC_PORTALS: String(n) })
      expect(c.syntheticPortals).toBe(n)
    }
    expect(() => loadConfig({ SILAS_HOME: devHome, SILAS_SYNTHETIC_PORTALS: '31' })).toThrow(
      /SILAS_SYNTHETIC_PORTALS/,
    )
  })

  it('allows the variables with SILAS_DEV=1 and records them for one startup warning', () => {
    const c = loadConfig({ LOCALAPPDATA: localAppData, SILAS_DEV: '1', ...devSettings })
    expect(c.home).toBe(realHome)
    expect(c.devOverrides).toEqual(Object.keys(devSettings))
    expect(() => loadConfig({ LOCALAPPDATA: localAppData, SILAS_DEV: 'yes' })).toThrow(/SILAS_DEV/)
  })

  it('keeps all four settings on a separate dev home', () => {
    const c = loadConfig({
      LOCALAPPDATA: localAppData,
      SILAS_HOME: join(localAppData, '.dev-home'),
      ...devSettings,
    })
    expect(c).toMatchObject({
      keyProvider: 'file',
      aiClient: 'fake',
      telegramClient: 'fake',
      devOverrides: [],
    })
    expect(c.allowedOrigins).toContain(devSettings.SILAS_DEV_ORIGINS)
  })

  it('refuses a home reached through a junction to the real home (#433)', () => {
    mkdirSync(realHome)
    const alias = join(localAppData, 'alias')
    symlinkSync(realHome, alias, 'junction')
    const elsewhere = join(localAppData, 'profile')
    expect(isRealHome(alias, localAppData, elsewhere)).toBe(true)
    expect(isRealHome(`${alias}${sep}`, localAppData, elsewhere)).toBe(true)
    for (const [name, value] of Object.entries(devSettings)) {
      const env = { LOCALAPPDATA: localAppData, SILAS_HOME: alias, [name]: value }
      expect(() => loadConfig(env, elsewhere)).toThrow(new RegExp(`${name}: dev-only, refused`))
    }
    const synthetic = {
      LOCALAPPDATA: localAppData,
      SILAS_HOME: alias,
      SILAS_SYNTHETIC_PORTALS: '1',
    }
    expect(() => loadConfig(synthetic, elsewhere)).toThrow(/SILAS_SYNTHETIC_PORTALS: dev-only/)
    expect(() => loadConfig({ ...synthetic, SILAS_DEV: '1' }, elsewhere)).toThrow(
      /SILAS_SYNTHETIC_PORTALS/,
    )
    // A home not yet made, under a junction to the real home's folder, is inside it all the same.
    rmSync(alias)
    rmSync(realHome, { recursive: true })
    const aliasLocal = join(mkdtempSync(join(tmpdir(), 'silas-config-alias-')), 'local')
    symlinkSync(localAppData, aliasLocal, 'junction')
    try {
      expect(isRealHome(join(aliasLocal, 'SilasPortals'), localAppData, elsewhere)).toBe(true)
    } finally {
      rmSync(dirname(aliasLocal), { recursive: true, force: true })
    }
  })

  it('refuses the real home with trailing dots or spaces, made or not (#433)', () => {
    const elsewhere = join(localAppData, 'profile')
    for (const made of [false, true]) {
      if (made) mkdirSync(realHome)
      for (const home of [`${realHome}.`, `${realHome} `, `${realHome}. .${sep}`]) {
        expect(isRealHome(home, localAppData, elsewhere)).toBe(true)
        const env = { LOCALAPPDATA: localAppData, SILAS_HOME: home, SILAS_SYNTHETIC_PORTALS: '1' }
        expect(() => loadConfig(env, elsewhere)).toThrow(/SILAS_SYNTHETIC_PORTALS: dev-only/)
      }
      expect(isRealHome(`${realHome}.dev`, localAppData, elsewhere)).toBe(false)
    }
  })

  it('refuses the real home named through the loopback admin share, where it is reachable (#433)', (ctx) => {
    if (process.platform !== 'win32') return ctx.skip()
    mkdirSync(realHome)
    const share = `\\\\localhost\\${realHome[0]}$${realHome.slice(2)}`
    try {
      statSync(share)
    } catch {
      return ctx.skip()
    }
    // Resolved, the share keeps its own form: only the file id shows it is the real home.
    const resolved = (p: string): string => realpathSync.native(p).toLowerCase()
    expect(resolved(share)).not.toBe(resolved(realHome))
    expect(isRealHome(share, localAppData, join(localAppData, 'profile'))).toBe(true)
  })

  it('finds the real home under the user profile when LOCALAPPDATA is unset or elsewhere (#433)', () => {
    const profile = mkdtempSync(join(tmpdir(), 'silas-config-profile-'))
    try {
      const userReal = join(profile, 'AppData', 'Local', 'SilasPortals')
      // Not made yet (a first run): the paths are compared as written.
      for (const local of [null, localAppData]) {
        expect(isRealHome(userReal, local, profile)).toBe(true)
        expect(isRealHome(join(profile, 'dev-home'), local, profile)).toBe(false)
      }
      mkdirSync(userReal, { recursive: true })
      const env = { SILAS_HOME: userReal, SILAS_SYNTHETIC_PORTALS: '1' }
      expect(() => loadConfig(env, profile)).toThrow(/SILAS_SYNTHETIC_PORTALS: dev-only/)
      expect(() => loadConfig({ SILAS_HOME: userReal, ...devSettings }, profile)).toThrow(
        /dev-only, refused on the real data home/,
      )
      const devHome = join(profile, 'dev-home')
      expect(loadConfig({ SILAS_HOME: devHome, ...devSettings }, profile).devOverrides).toEqual([])
    } finally {
      rmSync(profile, { recursive: true, force: true })
    }
  })
})

describe('config.json in the data home', () => {
  const homes: string[] = []
  afterEach(() => {
    for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true })
  })
  const homeWith = (content: string): string => {
    const home = mkdtempSync(join(tmpdir(), 'wb-config-'))
    homes.push(home)
    writeFileSync(join(home, CONFIG_FILE), content)
    return home
  }
  const LEGACY = join(BASE, 'wb-v01-checkout')

  it('fills in what the environment leaves out, and the environment wins', () => {
    const home = homeWith(String.fromCharCode(0xfeff) + JSON.stringify({ logLevel: 'debug' }))
    expect(loadConfig({ SILAS_HOME: home }).logLevel).toBe('debug')
    expect(loadConfig({ SILAS_HOME: home, SILAS_LOG_LEVEL: 'warn' }).logLevel).toBe('warn')
  })

  it('sets the log retention from the file or the environment, 1 to 365 days (#298)', () => {
    const home = homeWith(JSON.stringify({ logRetentionDays: 30 }))
    expect(loadConfig({ SILAS_HOME: home }).logRetentionDays).toBe(30)
    expect(loadConfig({ SILAS_HOME: home, SILAS_LOG_RETENTION_DAYS: '7' }).logRetentionDays).toBe(7)
    for (const bad of [0, -1, 366, 1.5, 'NaN', '', 'all', true]) {
      const badHome = homeWith(JSON.stringify({ logRetentionDays: bad }))
      expect(() => loadConfig({ SILAS_HOME: badHome })).toThrow(ConfigError)
    }
    expect(() => loadConfig({ SILAS_HOME: HOME, SILAS_LOG_RETENTION_DAYS: '0' })).toThrow(
      /SILAS_LOG_RETENTION_DAYS/,
    )
  })

  it('is optional', () => {
    const home = mkdtempSync(join(tmpdir(), 'wb-config-'))
    homes.push(home)
    expect(loadConfig({ SILAS_HOME: home }).logLevel).toBe('info')
  })

  it('still loads a file that names v0.1’s checkout and hub, and ignores them', () => {
    const old = { legacyRoot: 'relative\\path', legacyHub: 'http://127.0.0.1:8766' }
    const c = loadConfig({ SILAS_HOME: homeWith(JSON.stringify(old)) })
    expect(c).not.toHaveProperty('legacyRoot')
    expect(c).not.toHaveProperty('legacyHubUrl')
  })

  it('refuses a broken file, unknown settings and bad values, naming the file', () => {
    const cases: [string, RegExp][] = [
      ['{ "logLevel": ', /config\.json is invalid/],
      [JSON.stringify({ legacy_root: LEGACY }), /config\.json is invalid[\s\S]*legacy_root/],
      [JSON.stringify({ bootstrapToken: 'x'.repeat(40) }), /config\.json is invalid/],
      [JSON.stringify({ logLevel: 'loud' }), /settings in .*config\.json[\s\S]*LOG_LEVEL/],
    ]
    for (const [content, error] of cases) {
      const home = homeWith(content)
      expect(() => loadConfig({ SILAS_HOME: home })).toThrow(ConfigError)
      expect(() => loadConfig({ SILAS_HOME: home })).toThrow(error)
    }
  })
})
