// `cli screens` and doctor's screens lines (#75): the settings go to config.json and back, a bad
// name is refused before anything is written, and Funnel on is a warning. Tailscale is never run:
// a fake answers for it. Synthetic names only.
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadConfig } from '../src/config.ts'
import type { RunCommand } from '../src/ops/doctor.ts'
import {
  devicesPair,
  formatPairCode,
  pageExtras,
  portalScopes,
  screensChecks,
  screensOff,
  screensSet,
  screensStatus,
} from '../src/ops/screens.ts'
import { examplePlugin, tempHome, testConfig } from './helpers.ts'

let home: string
let cleanup: () => Promise<void>

beforeEach(async () => {
  ;({ home, cleanup } = await tempHome())
})
afterEach(async () => {
  await cleanup()
})

/** Tailscale as a fake: its status names this machine, its serve status says whether Funnel is on. */
const tailscale =
  (funnel: boolean): RunCommand =>
  (_file, args) =>
    Promise.resolve({
      code: 0,
      stderr: '',
      stdout:
        args[0] === 'status'
          ? JSON.stringify({ Self: { DNSName: 'Zorbulon-Hub.example-tail.ts.net.' } })
          : JSON.stringify({
              AllowFunnel: funnel ? { 'zorbulon-hub.example-tail.ts.net:443': true } : {},
            }),
    })

describe('cli screens (#75)', () => {
  it('sets the name from Tailscale and the default port, and core reads them', async () => {
    const config = testConfig(home)
    const set = await screensSet(config, [], tailscale(false))
    expect(set).toEqual({ host: 'zorbulon-hub.example-tail.ts.net', port: 47100, on: true })
    expect(loadConfig({ SILAS_HOME: home }).screens).toEqual({
      host: 'zorbulon-hub.example-tail.ts.net',
      port: 47100,
    })
    expect(await screensChecks(loadConfig({ SILAS_HOME: home }), tailscale(false))).toMatchObject([
      { name: 'Screens', level: 'ok' },
      { name: 'Tailscale Funnel', level: 'ok' },
    ])
    expect(await screensChecks(config, tailscale(true))).toMatchObject([
      { name: 'Screens', level: 'ok' },
      { name: 'Tailscale Funnel', level: 'warn' },
    ])
    expect(screensOff(config)).toEqual({ host: null, port: null, on: false })
    expect(loadConfig({ SILAS_HOME: home }).screens).toBeNull()
  })

  it('refuses a name with a scheme or a path, and leaves the file as it was', async () => {
    const config = testConfig(home)
    await screensSet(config, ['--host', 'hub.example.test', '--port', '47200'], tailscale(false))
    const before = await readFile(join(home, 'config.json'), 'utf8')
    for (const bad of ['https://hub.example.test', 'hub.example.test/pair', 'hub example']) {
      await expect(screensSet(config, ['--host', bad], tailscale(false))).rejects.toThrow(
        /isn't a private name/,
      )
    }
    await expect(
      screensSet(config, ['--host', 'hub.example.test', '--port', '0'], tailscale(false)),
    ).rejects.toThrow(/--port/)
    expect(await readFile(join(home, 'config.json'), 'utf8')).toBe(before)
    expect(screensStatus(config)).toEqual({ host: 'hub.example.test', port: 47200, on: true })
  })

  it('saves the name as a browser sends it, and refuses port 80 with the reason', async () => {
    const config = testConfig(home)
    // A browser never sends :443 or a port's leading zeros, so the Host would never match them.
    const set = async (host: string) =>
      (await screensSet(config, ['--host', host], tailscale(false))).host
    expect(await set('hub.example.test:443')).toBe('hub.example.test')
    expect(await set('hub.example.test:08443')).toBe('hub.example.test:8443')
    // A loopback name for dev is plain http, where 443 is a port like any other.
    expect(await set('127.0.0.1:443')).toBe('127.0.0.1:443')
    await expect(set('hub.example.test:80')).rejects.toThrow(/port 80 can't reach/)
    // A home that already holds :443 loads without it.
    await writeFile(
      join(home, 'config.json'),
      JSON.stringify({ privateHost: 'hub.example.test:443', screensPort: 47100 }),
    )
    expect(loadConfig({ SILAS_HOME: home }).screens).toEqual({
      host: 'hub.example.test',
      port: 47100,
    })
  })
})

describe('cli devices pair --portals (#75)', () => {
  it('pairs with only the named portals and the layout, and refuses an id it has no portal for', async () => {
    expect(portalScopes(undefined)).toEqual(['plugin:*', 'layout'])
    expect(portalScopes(['example', ' example'], [examplePlugin])).toEqual([
      'plugin:example',
      'layout',
    ])
    expect(() => portalScopes(['example', 'zorbulon'], [examplePlugin])).toThrow(
      'No portal "zorbulon". "cli plugins list" lists them.',
    )
    expect(() => portalScopes([''], [examplePlugin])).toThrow(/at least one portal/)
    const config = testConfig(home)
    // Refused before the database is opened.
    await expect(devicesPair(config, 'Zorbulon tablet', ['zorbulon'])).rejects.toThrow(/No portal/)
  })

  it("names what a portal's page reaches beyond it, and nothing for the rest", () => {
    const made = {
      name: 'Zorbulon tablet',
      code: 'ABCD-EFGH',
      scopes: ['plugin:red-light', 'layout'],
      expiresAt: '2026-05-01T12:05:00.000Z',
      link: null,
    }
    const extras = formatPairCode(made).find((l) => l.startsWith('And, for'))
    expect(extras).toMatch(/hue\.lights, hue\.rooms, nudges\.allowLock/)
    // A Daily item's red light (#1475): the bulbs, and core's own goal actions.
    expect(pageExtras(['plugin:todo', 'layout'])).toEqual([
      'hue.lights',
      'nudges.allowLock',
      'nudges.clearLight',
      'nudges.list',
      'nudges.removeGoal',
      'nudges.setBack',
      'nudges.setLight',
      'nudges.setTime',
    ])
    expect(pageExtras(['plugin:weight', 'layout'])).toEqual([])
    expect(pageExtras(['plugin:*', 'layout'])).toEqual([])
  })
})
