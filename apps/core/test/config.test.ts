import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { APP_ORIGINS, ConfigError, loadConfig } from '../src/config.ts'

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
      legacyRoot: null,
      legacyHubUrl: 'http://127.0.0.1:8766',
      keyProvider: 'keyring',
      bootstrapToken: null,
      devPlugins: false,
      aiClient: 'anthropic',
      aiKey: 'live',
    })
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

  it('requires absolute paths', () => {
    expect(() => loadConfig({ WIDGETBUTLER_HOME: 'relative\\home' })).toThrow(/absolute/)
    expect(() =>
      loadConfig({ WIDGETBUTLER_HOME: HOME, WIDGETBUTLER_LEGACY_ROOT: 'legacy' }),
    ).toThrow(/absolute/)
  })

  it('parses port, log level, lifeline and legacy root', () => {
    const c = loadConfig({
      WIDGETBUTLER_HOME: HOME,
      WIDGETBUTLER_PORT: '43210',
      WIDGETBUTLER_LOG_LEVEL: 'debug',
      WIDGETBUTLER_LIFELINE: 'stdin',
      WIDGETBUTLER_LEGACY_ROOT: join(BASE, 'legacy'),
    })
    expect(c).toMatchObject({ port: 43210, logLevel: 'debug', lifeline: 'stdin' })
    expect(c.legacyRoot).toBe(join(BASE, 'legacy'))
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
