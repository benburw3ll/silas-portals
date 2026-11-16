// The commissioning state's storage (ADR-0034 decision 6, condition 7), the on-link filter
// (condition 13) and the switch rate (condition 5), with fakes: a secrets map whose writes can
// fail, a fake clock, and a fake set of network adapters. Invented values only.
import '../server/matter-env.ts'

import type { PluginSecrets } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import type { NetworkInterfaceInfo } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isOnLink, onLinkOnly } from '../server/network.ts'
import { SwitchRate } from '../server/rate.ts'
import { STATE_SECRET } from '../server/schema.ts'
import { SecretsStorageDriver, unwrap, WRITE_EVERY_MS, wrap } from '../server/storage.ts'

const quiet = fakeContext().ctx.log

/** ctx.secrets over a map, whose next write fails when told. */
function flaky() {
  const map = new Map<string, string>()
  const control = { failNext: false, sets: 0, replace: false }
  const secrets: PluginSecrets = {
    ...fakeContext({ secrets: map }).ctx.secrets,
    get: (n) => Promise.resolve(map.get(n) ?? null),
    set: (n, v, options) => {
      control.sets++
      control.replace = options?.replace === true
      if (control.failNext) {
        control.failNext = false
        return Promise.reject(new Error('Zorbulon write failure'))
      }
      map.set(n, v)
      return Promise.resolve()
    },
  }
  return { map, control, secrets }
}

describe('the state in ctx.secrets', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('stores the whole state base64-wrapped as a replace, and reads it back', async () => {
    const { map, control, secrets } = flaky()
    const driver = await SecretsStorageDriver.open({ secrets, log: quiet, now: () => Date.now() })
    driver.set(['root', 'basic'], 'nodeLabel', 'Switch A')
    await driver.flush()
    // A replace: core's scrubber keeps only the latest state (condition 7).
    expect(control.replace).toBe(true)
    const raw = map.get(STATE_SECRET) ?? ''
    expect(raw).toMatch(/^[A-Za-z0-9+/]+=*$/)
    expect(raw).not.toContain('Switch A')
    expect(unwrap(raw)).toEqual({ 'root.basic': { nodeLabel: 'Switch A' } })
    expect(unwrap(wrap({ a: { b: 1 } }))).toEqual({ a: { b: 1 } })
  })

  it('leaves the last good value when a set throws, and writes the state again later', async () => {
    const { map, control, secrets } = flaky()
    const driver = await SecretsStorageDriver.open({ secrets, log: quiet, now: () => Date.now() })
    driver.set(['fabrics'], 'one', 1)
    await driver.flush()
    const good = map.get(STATE_SECRET)
    control.failNext = true
    driver.set(['fabrics'], 'two', 2)
    await driver.flush()
    expect(map.get(STATE_SECRET)).toBe(good)
    expect(driver.stats.failed).toBe(1)
    // On stop (or the next change) the whole state is written again.
    await driver.close()
    expect(unwrap(map.get(STATE_SECRET) ?? null)).toEqual({ fabrics: { one: 1, two: 2 } })
  })

  it('writes at most once a second, the latest state, plus once on stop', async () => {
    const { map, control, secrets } = flaky()
    const driver = await SecretsStorageDriver.open({ secrets, log: quiet, now: () => Date.now() })
    for (let i = 0; i < 100; i++) driver.set(['counters'], 'n', i)
    await vi.advanceTimersByTimeAsync(0)
    expect(control.sets).toBe(1)
    for (let i = 100; i < 200; i++) driver.set(['counters'], 'n', i)
    await vi.advanceTimersByTimeAsync(WRITE_EVERY_MS / 2)
    expect(control.sets).toBe(1)
    await vi.advanceTimersByTimeAsync(WRITE_EVERY_MS)
    expect(control.sets).toBe(2)
    expect(unwrap(map.get(STATE_SECRET) ?? null)).toEqual({ counters: { n: 199 } })
    driver.set(['counters'], 'n', 200)
    await driver.close()
    expect(control.sets).toBe(3)
    expect(unwrap(map.get(STATE_SECRET) ?? null)).toEqual({ counters: { n: 200 } })
  })
})

describe('on-link senders only', () => {
  const adapters: NodeJS.Dict<NetworkInterfaceInfo[]> = {
    'Example LAN': [
      {
        address: 'fd12:3456:789a:1::10',
        netmask: 'ffff:ffff:ffff:ffff::',
        family: 'IPv6',
        mac: '00:00:00:00:00:00',
        internal: false,
        cidr: 'fd12:3456:789a:1::10/64',
        scopeid: 0,
      },
    ],
  }

  it('takes this machine, link-local senders and the adapters own prefixes, and drops the rest', () => {
    expect(isOnLink('::1', adapters)).toBe(true)
    expect(isOnLink('fe80::1234:5678%12', adapters)).toBe(true)
    expect(isOnLink('fd12:3456:789a:1::99', adapters)).toBe(true)
    expect(isOnLink('fd12:3456:789a:2::99', adapters)).toBe(false)
    expect(isOnLink('2001:db8::1', adapters)).toBe(false)
    expect(isOnLink('192.0.2.1', adapters)).toBe(false)
    expect(isOnLink('::ffff:192.0.2.1', adapters)).toBe(false)
  })

  it("drops an off-link sender's datagram before matter.js sees it", () => {
    let listener: ((i: string | undefined, a: string, p: number, d: Uint8Array) => void) | null =
      null
    const socket = {
      onData: (l: typeof listener) => {
        listener = l
        return { close: () => Promise.resolve() }
      },
    }
    const seen: string[] = []
    let dropped = 0
    const wrapped = onLinkOnly(
      socket as never,
      () => {
        dropped++
      },
      (a) => isOnLink(a, adapters),
    )
    wrapped.onData((_i, address) => {
      seen.push(address)
    })
    const send = listener as unknown as (
      i: string | undefined,
      a: string,
      p: number,
      d: Uint8Array,
    ) => void
    send(undefined, 'fe80::1', 5540, new Uint8Array())
    send(undefined, '2001:db8::1', 5540, new Uint8Array())
    expect(seen).toEqual(['fe80::1'])
    expect(dropped).toBe(1)
  })
})
describe('SwitchRate (condition 5)', () => {
  it('passes one change a second per switch, the last state winning', () => {
    let now = 0
    const waiting: { at: number; run: () => void }[] = []
    const sent: [string, boolean][] = []
    const rate = new SwitchRate((id, on) => sent.push([id, on]), {
      now: () => now,
      after: (ms, run) => {
        waiting.push({ at: now + ms, run })
        return () => undefined
      },
    })
    rate.change('sw-aaaaaaaa', true)
    rate.change('sw-aaaaaaaa', false)
    rate.change('sw-aaaaaaaa', true)
    rate.change('sw-bbbbbbbb', true)
    expect(sent).toEqual([
      ['sw-aaaaaaaa', true],
      ['sw-bbbbbbbb', true],
    ])
    expect(waiting.map((w) => w.at)).toEqual([1_000])
    now = 1_000
    waiting.shift()?.run()
    expect(sent.at(-1)).toEqual(['sw-aaaaaaaa', true])
    expect(sent).toHaveLength(3)
  })
})
