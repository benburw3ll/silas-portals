// ctx.after (ADR-0079, #1332): work an action, a Telegram command or an alert button hands core
// runs once that code answered without throwing, in no turn: past the caller's deadline, with a
// context of its own in the same chain one call deeper (it may act when the call could, never
// place), until its own limit or core's stop. A job's, a listener's and the work's own `after`
// throw. A synthetic portal on a synthetic host; no browser is reached.
import {
  ActionError,
  defineAction,
  defineJob,
  defineManifest,
  definePlugin,
  implement,
  SDK_API_VERSION,
  type PluginBrowser,
  type PluginContext,
} from '@silas/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { EventBus } from '../src/events/bus.ts'
import type { AuditRow, CallAudit } from '../src/plugins/audit.ts'
import { NO_ACT, type ActGrant, type BrowserSource } from '../src/plugins/browser.ts'
import { pressCaller, PluginHost } from '../src/plugins/host.ts'
import { PluginRegistry } from '../src/plugins/registry.ts'
import { fakeAi, silentLogger, testProfile } from './helpers.ts'

const HOST = 'shop.example.com'
const TURN_MS = 120_000

/** What the work saw of its own context, once it ran. */
interface Seen {
  owners: boolean
  pressed: boolean
  aborted: boolean
  startedBy: string
  nested: 'throws' | 'took'
}

let seen: Seen[] = []
let handedWork: ((ctx: PluginContext) => Promise<void>) | null = null

/** The act grant core gave a context, as the stand-in browser below keeps it. */
const grantOf = (ctx: PluginContext): ActGrant =>
  (ctx.browser as unknown as { grant: ActGrant }).grant

const fill = async (later: PluginContext) => {
  // Longer than the turn that asked for it.
  await new Promise((resolve) => setTimeout(resolve, 200_000))
  let nested: Seen['nested'] = 'took'
  try {
    later.after(() => Promise.resolve())
  } catch {
    nested = 'throws'
  }
  const { owners, pressed } = grantOf(later)
  seen.push({ owners, pressed, aborted: later.signal.aborted, startedBy: later.startedBy, nested })
}

let jobAfter: 'throws' | 'took' | null = null

const zorb = definePlugin({
  manifest: defineManifest({
    id: 'zorb',
    name: 'Example Portal',
    version: '0.1.0',
    description: 'An invented portal that fills a cart.',
    apiVersion: SDK_API_VERSION,
    browserHosts: [HOST],
    browserDrawnHosts: [HOST],
    browserActHosts: [HOST],
  }),
  actions: [
    implement(
      defineAction({
        name: 'zorb.fill',
        description: 'Fills the invented cart after it answered.',
        input: z.object({}),
        output: z.object({ pressed: z.boolean() }),
        mutates: true,
        timeoutMs: 420_000,
      }),
      (_input, ctx) => {
        ctx.after(handedWork ?? fill)
        return { pressed: grantOf(ctx).pressed }
      },
    ),
    implement(
      defineAction({
        name: 'zorb.broken',
        description: 'Hands work over, then refuses.',
        input: z.object({}),
        output: z.object({ ok: z.boolean() }),
        mutates: true,
      }),
      (_input, ctx) => {
        ctx.after(fill)
        throw new ActionError('nope', 'Refused on purpose.', 409)
      },
    ),
  ],
  jobs: [
    defineJob({
      name: 'zorb.tick',
      description: 'An invented job that tries to hand work over.',
      schedule: '0 * * * *',
      run: (ctx) => {
        try {
          ctx.after(fill)
          jobAfter = 'took'
        } catch {
          jobAfter = 'throws'
        }
        return Promise.resolve()
      },
    }),
  ],
})

/** A host over the portal, whose browser only keeps the act grant each context got. */
function setUp() {
  const rows: AuditRow[] = []
  const audit = {
    record: (row: AuditRow) => {
      rows.push(row)
      return Promise.resolve()
    },
  } as unknown as CallAudit
  const browser: BrowserSource = {
    forPlugin: (_id, _hosts, _signal, _cause, _drawn, act = NO_ACT) =>
      ({ grant: act }) as unknown as PluginBrowser,
    view: () => {
      throw new Error('not asked here')
    },
    open: () => 'sent',
  }
  const host = new PluginHost(new PluginRegistry([zorb]), {
    bus: new EventBus(silentLogger()),
    log: silentLogger(),
    ai: fakeAi().ai,
    profile: () => testProfile(),
    audit,
    browser,
  })
  return { host, rows }
}

afterEach(() => {
  vi.useRealTimers()
  seen = []
  handedWork = null
  jobAfter = null
})

describe('work handed over with ctx.after (#1332)', () => {
  it('runs after the action answered and past a 120 s turn, with the owner’s act grant and no place grant', async () => {
    vi.useFakeTimers()
    const { host, rows } = setUp()
    const turn = new AbortController()
    setTimeout(() => {
      turn.abort(new DOMException('The turn ended.', 'TimeoutError'))
    }, TURN_MS)
    // The owner's press in the body: the call itself may place.
    const outcome = await host.call(
      'zorb.fill',
      {},
      { caller: pressCaller('zorb'), signal: turn.signal },
    )
    expect(outcome).toEqual({ ok: true, output: { pressed: true } })
    expect(seen).toEqual([])
    await vi.advanceTimersByTimeAsync(200_000)
    expect(turn.signal.aborted).toBe(true)
    expect(await host.afterIdle()).toBe(true)
    expect(seen).toEqual([
      { owners: true, pressed: false, aborted: false, startedBy: 'other', nested: 'throws' },
    ])
    // Audited as a portal's call is: what handed it over, how it ended; never a value.
    expect(rows).toEqual([
      expect.objectContaining({
        callerKind: 'plugin',
        callerId: 'zorb',
        action: 'after:zorb.fill',
        outcome: 'ok',
        depth: 1,
      }),
    ])
  })

  it('starts none for an action or a command that threw, and a job’s ctx.after throws', async () => {
    const { host, rows } = setUp()
    const refused = await host.call('zorb.broken', {}, { caller: pressCaller('zorb') })
    expect(refused).toMatchObject({ ok: false, error: 'nope' })
    // A command's context: kept while it runs, started only once it answered.
    const signal = new AbortController().signal
    const command = { action: '/fill', label: '/fill', writes: true }
    const ran: string[] = []
    await expect(
      host.watched(command, signal, () => {
        host.context('zorb', signal, undefined, undefined, '/fill').after(() => {
          ran.push('thrown')
          return Promise.resolve()
        })
        return Promise.reject(new ActionError('nope', 'Refused on purpose.', 409))
      }),
    ).rejects.toThrow('Refused on purpose.')
    await host.watched(command, signal, () => {
      host.context('zorb', signal, undefined, undefined, '/fill').after(() => {
        ran.push('answered')
        return Promise.resolve()
      })
      return Promise.resolve('ok')
    })
    expect(await host.afterIdle()).toBe(true)
    expect(ran).toEqual(['answered'])
    expect(seen).toEqual([])
    expect(rows.map((r) => r.action)).toEqual(['after:/fill'])
    // A job and a context that serves no call hand nothing over.
    const [job] = host.jobs()
    await job?.run(signal, new Date())
    expect(jobAfter).toBe('throws')
    expect(() => {
      host.context('zorb', signal).after(() => Promise.resolve())
    }).toThrow(/can't hand work over here/)
  })

  it('ends when core stops, and core waits for it', async () => {
    const { host, rows } = setUp()
    let woundDown = false
    handedWork = async (later) => {
      await new Promise((resolve) => {
        later.signal.addEventListener('abort', resolve)
      })
      // What it writes as it winds down, after the abort: core waits for that too.
      await new Promise((resolve) => setTimeout(resolve, 30))
      woundDown = true
    }
    expect((await host.call('zorb.fill', {}, { caller: pressCaller('zorb') })).ok).toBe(true)
    await Promise.resolve()
    expect(await host.afterIdle(20)).toBe(false)
    host.stop()
    expect(await host.afterIdle(1_000)).toBe(true)
    expect(woundDown).toBe(true)
    expect(rows).toEqual([
      expect.objectContaining({ action: 'after:zorb.fill', outcome: 'aborted' }),
    ])
  })
})
