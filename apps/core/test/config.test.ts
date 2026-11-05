import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { APP_ORIGINS, CONFIG_FILE, ConfigError, loadConfig } from '../src/config.ts'

// Built from the temp folder so they are absolute on every OS (CI runs on Linux).
const BASE = tmpdir()
const HOME = join(BASE, 'wb-test-home')

describe('loadConfig', () => {
  it('uses WIDGETBUTLER_HOME and safe defaults', () => {
    const c = loadConfig({ WIDGETBUTLER_HOME: HOME })
    expect(c).toEqual({
      home: HOME,
      port: 0,
      logLevel: 'info',
      lifeline: 'none',
      allowedOrigins: APP_ORIGINS,
      keyProvider: 'keyring',
      bootstrapToken: null,
      devPlugins: false,
      aiClient: 'anthropic',
      aiKey: 'live',
      telegramClient: 'telegram',
      telegramKey: 'live',
    })
  })

  it('picks the fake Telegram client or the dev bot only when asked', () => {
    const c = loadConfig({
      WIDGETBUTLER_HOME: HOME,
      WIDGETBUTLER_TELEGRAM_CLIENT: 'fake',
      WIDGETBUTLER_TELEGRAM_KEY: 'dev',
    })
    expect([c.telegramClient, c.telegramKey]).toEqual(['fake', 'dev'])
    expect(() => loadConfig({ WIDGETBUTLER_HOME: HOME, WIDGETBUTLER_TELEGRAM_KEY: 'x' })).toThrow(
      /WIDGETBUTLER_TELEGRAM_KEY/,
    )
  })

  it('picks the fake AI client or the dev key only when asked', () => {
    const c = loadConfig({
      WIDGETBUTLER_HOME: HOME,
      WIDGETBUTLER_AI_CLIENT: 'fake',
      WIDGETBUTLER_AI_KEY: 'dev',
    })
    expect([c.aiClient, c.aiKey]).toEqual(['fake', 'dev'])
    expect(() => loadConfig({ WIDGETBUTLER_HOME: HOME, WIDGETBUTLER_AI_CLIENT: 'openai' })).toThrow(
      /WIDGETBUTLER_AI_CLIENT/,
    )
  })

  it('loads dev-only plugins only when asked', () => {
    const dev = (v: string) => loadConfig({ WIDGETBUTLER_HOME: HOME, WIDGETBUTLER_DEV_PLUGINS: v })
    expect([dev('1').devPlugins, dev('true').devPlugins, dev('0').devPlugins]).toEqual([
      true,
      true,
      false,
    ])
    expect(() => dev('yes')).toThrow(/WIDGETBUTLER_DEV_PLUGINS/)
  })

  it('accepts a bootstrap token only if it is long enough', () => {
    const token = 'b'.repeat(43)
    expect(
      loadConfig({ WIDGETBUTLER_HOME: HOME, WIDGETBUTLER_BOOTSTRAP_TOKEN: token }).bootstrapToken,
    ).toBe(token)
    expect(() =>
      loadConfig({ WIDGETBUTLER_HOME: HOME, WIDGETBUTLER_BOOTSTRAP_TOKEN: 'short' }),
    ).toThrow(/WIDGETBUTLER_BOOTSTRAP_TOKEN/)
  })

  it('lets dev and tests keep the master key in a file', () => {
    expect(
      loadConfig({ WIDGETBUTLER_HOME: HOME, WIDGETBUTLER_KEY_PROVIDER: 'file' }).keyProvider,
    ).toBe('file')
    expect(() =>
      loadConfig({ WIDGETBUTLER_HOME: HOME, WIDGETBUTLER_KEY_PROVIDER: 'vault' }),
    ).toThrow(/WIDGETBUTLER_KEY_PROVIDER/)
  })

  it('falls back to LOCALAPPDATA\\WidgetButler', () => {
    expect(loadConfig({ LOCALAPPDATA: join(BASE, 'AppData') }).home).toBe(
      join(BASE, 'AppData', 'WidgetButler'),
    )
  })

  it('refuses to guess a home', () => {
    expect(() => loadConfig({})).toThrow(ConfigError)
  })

  it('requires an absolute home, and ignores v0.1’s checkout', () => {
    expect(() => loadConfig({ WIDGETBUTLER_HOME: 'relative\\home' })).toThrow(/absolute/)
    const c = loadConfig({ WIDGETBUTLER_HOME: HOME, WIDGETBUTLER_LEGACY_ROOT: 'legacy' })
    expect(c).not.toHaveProperty('legacyRoot')
  })

  it('parses port, log level and lifeline', () => {
    const c = loadConfig({
      WIDGETBUTLER_HOME: HOME,
      WIDGETBUTLER_PORT: '43210',
      WIDGETBUTLER_LOG_LEVEL: 'debug',
      WIDGETBUTLER_LIFELINE: 'stdin',
    })
    expect(c).toMatchObject({ port: 43210, logLevel: 'debug', lifeline: 'stdin' })
  })

  it('rejects bad values with a readable message', () => {
    expect(() => loadConfig({ WIDGETBUTLER_HOME: HOME, WIDGETBUTLER_PORT: '70000' })).toThrow(
      /WIDGETBUTLER_PORT/,
    )
    expect(() => loadConfig({ WIDGETBUTLER_HOME: HOME, WIDGETBUTLER_LOG_LEVEL: 'loud' })).toThrow(
      /WIDGETBUTLER_LOG_LEVEL/,
    )
  })

  it('accepts loopback dev origins only', () => {
    const c = loadConfig({
      WIDGETBUTLER_HOME: HOME,
      WIDGETBUTLER_DEV_ORIGINS: 'http://localhost:5173, http://127.0.0.1:5174',
    })
    expect(c.allowedOrigins).toEqual([
      ...APP_ORIGINS,
      'http://localhost:5173',
      'http://127.0.0.1:5174',
    ])
    for (const bad of ['https://evil.test', 'http://localhost:5173/path', 'not a url']) {
      expect(() => loadConfig({ WIDGETBUTLER_HOME: HOME, WIDGETBUTLER_DEV_ORIGINS: bad })).toThrow(
        /WIDGETBUTLER_DEV_ORIGINS/,
      )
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
    expect(loadConfig({ WIDGETBUTLER_HOME: home }).logLevel).toBe('debug')
    expect(loadConfig({ WIDGETBUTLER_HOME: home, WIDGETBUTLER_LOG_LEVEL: 'warn' }).logLevel).toBe(
      'warn',
    )
  })

  it('is optional', () => {
    const home = mkdtempSync(join(tmpdir(), 'wb-config-'))
    homes.push(home)
    expect(loadConfig({ WIDGETBUTLER_HOME: home }).logLevel).toBe('info')
  })

  it('still loads a file that names v0.1’s checkout and hub, and ignores them', () => {
    const old = { legacyRoot: 'relative\\path', legacyHub: 'http://127.0.0.1:8766' }
    const c = loadConfig({ WIDGETBUTLER_HOME: homeWith(JSON.stringify(old)) })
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
      expect(() => loadConfig({ WIDGETBUTLER_HOME: home })).toThrow(ConfigError)
      expect(() => loadConfig({ WIDGETBUTLER_HOME: home })).toThrow(error)
    }
  })
})
