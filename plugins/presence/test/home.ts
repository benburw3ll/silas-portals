// One synthetic home for Presence's tests: a database, the secret, a fake probe, a moving fake
// clock, and every emit, drop and log line it makes. Documentation addresses only (RFC 7042,
// RFC 5737).
import type { PluginContext, PluginDb, PluginLogger } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import type { z } from 'zod'
import type { HomePoint } from '../server/apple/devices.ts'
import plugin, { DEVICES_SECRET, presencePlugin } from '../server/index.ts'
import type { Device, Neighbour, Probe } from '../server/probe.ts'
import type { SearchClock } from '../server/search.ts'
import { FakeHelper } from './fake-helper.ts'

export const T0 = new Date('2026-01-02T03:04:00.000Z')
export const MAC = '00-00-5e-00-53-01'
export const IP = '192.0.2.10'
export const NAMED = JSON.stringify([
  { id: 'Device A', mac: MAC.toUpperCase().replaceAll('-', ':'), ip: IP },
])
export const minutes = (n: number) => new Date(T0.getTime() + n * 60_000)

/**
 * A fake probe: sees the named devices while `here` is true; counts its looks. Its sweep answers
 * `neighbours`, the devices on the fake home network, and counts its sweeps.
 */
export class FakeProbe implements Probe {
  here = false
  looks = 0
  sweeps = 0
  neighbours: Neighbour[] = []
  during: (() => Promise<void>) | null = null
  fail = false
  sweepFail = false
  async look(devices: readonly Device[]): Promise<string[]> {
    this.looks++
    await this.during?.()
    // A real probe's failure can carry the command line: it must never reach a log.
    if (this.fail) throw new Error(`Command failed: ping -n 1 -w 500 ${IP} (${MAC})`)
    return this.here ? devices.map((d) => d.id) : []
  }
  /** What each sweep was told to prefer: the check's sweep names the stored addresses. */
  readonly preferred: (readonly string[] | undefined)[] = []
  sweep(_signal?: AbortSignal, prefer?: readonly string[]): Promise<Neighbour[]> {
    this.sweeps++
    this.preferred.push(prefer)
    if (this.sweepFail) {
      return Promise.reject(new Error(`Command failed: arp -a -N ${IP} (${MAC})`))
    }
    return Promise.resolve(this.neighbours.map((n) => ({ ...n })))
  }
}

/** The search's clock, moved by hand: `tick` runs each timer that falls due, in order. */
export class FakeClock implements SearchClock {
  #now = T0.getTime()
  #timers: { at: number; run: () => Promise<void> }[] = []
  now(): number {
    return this.#now
  }
  after(ms: number, run: () => Promise<void>): () => void {
    const timer = { at: this.#now + ms, run }
    this.#timers.push(timer)
    return () => {
      this.#timers = this.#timers.filter((t) => t !== timer)
    }
  }
  /** Moves the clock on by `ms`, running each timer due on the way. */
  async tick(ms: number): Promise<void> {
    const until = this.#now + ms
    for (;;) {
      const next = this.#timers.filter((t) => t.at <= until).sort((a, b) => a.at - b.at)[0]
      if (next === undefined) break
      this.#timers = this.#timers.filter((t) => t !== next)
      this.#now = next.at
      await next.run()
    }
    this.#now = until
  }
}

/** One home: a database, the secret, a fake probe, and every emit and log line it makes. */
export function home(
  opts: {
    named?: string | null
    db?: PluginDb
    probe?: FakeProbe
    helper?: FakeHelper
    /** The point an Apple device's `here` is judged from; none by default, as in core. */
    point?: HomePoint
  } = {},
) {
  const db = opts.db ?? testDb(plugin.migrations)
  const stored = new Map<string, string>()
  const named = opts.named === undefined ? NAMED : opts.named
  if (named !== null) stored.set(DEVICES_SECRET, named)
  const probe = opts.probe ?? new FakeProbe()
  const helper = opts.helper ?? new FakeHelper()
  const point = opts.point
  const clock = new FakeClock()
  const def = presencePlugin({
    probe,
    helper,
    searchClock: clock,
    ...(point === undefined ? {} : { home: () => point }),
  })
  const emitted: { topic: string; payload: unknown }[] = []
  const dropped: string[] = []
  const lines: string[] = []
  const line = (obj: object, msg?: string) => lines.push(JSON.stringify({ obj, msg }))
  const log: PluginLogger = { debug: line, info: line, warn: line, error: line }
  const at = (now: Date) => {
    const fake = fakeContext({ now, db, secrets: stored, log })
    // One shared record across the contexts of a moving clock.
    const ctx: PluginContext = {
      ...fake.ctx,
      emit: (event, payload) => {
        fake.ctx.emit(event, payload)
        emitted.push(fake.emitted.at(-1) ?? { topic: '', payload: null })
      },
      dropRetained: (event) => {
        dropped.push(event.topic)
      },
    }
    return ctx
  }
  const job = (name: string) => {
    const found = def.jobs.find((j) => j.name === name)
    if (found === undefined) throw new Error('no such job')
    return found
  }
  const run = async (name: string, now: Date) => {
    await job(name).run({ ...at(now), scheduledFor: now })
  }
  // The input is checked and its defaults filled in, as core does before an action runs.
  const call = async <C extends { name: string; input: z.ZodType; output: z.ZodType }>(
    contract: C,
    input: object,
    now = T0,
  ): Promise<z.output<C['output']>> => {
    const action = def.actions.find((a) => a.contract.name === contract.name)
    if (action === undefined) throw new Error('no such action')
    const checked: unknown = contract.input.parse(input)
    return contract.output.parse(await action.run(checked, at(now))) as z.output<C['output']>
  }
  const statusOf = async (now = T0) => await def.status?.(at(now))
  return { db, def, probe, helper, clock, emitted, dropped, lines, at, run, call, statusOf, stored }
}
