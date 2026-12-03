// A fake Find My helper for every Presence test (O45): it answers from synthetic fixtures
// (Device A, Item A, latitude 0 and longitude 0), counts what it was asked, and never starts a
// process or reaches Apple. A test sets what Apple "has" (the devices, the reports, the code it
// expects) and what goes wrong next (`fail`).
import {
  HelperError,
  type CodeAnswer,
  type DevicesAnswer,
  type FindMyHelper,
  type HelperDevice,
  type HelperErrorKind,
  type HelperItem,
  type HelperLocation,
  type ItemReportsAnswer,
  type SignInAnswer,
  type VersionAnswer,
} from '../server/apple/helper.ts'
import type { AppleAccount } from '../contract.ts'

/** The code the fake Apple "sent". */
export const FAKE_CODE = '000000'

/** A location at latitude 0 and longitude 0, taken at `at`. */
export const fakeLocation = (at: Date, lat = 0, lon = 0): HelperLocation => ({
  lat,
  lon,
  accuracyM: 10,
  at: at.toISOString(),
})

/**
 * One request the fake got: its name, its account when it had one, and the device a devices
 * request named. Never a secret of its input.
 */
export interface FakeCall {
  op: 'version' | 'signIn' | 'submitCode' | 'devices' | 'itemReports' | 'stop'
  account?: AppleAccount
  deviceId?: string | null
}

export class FakeHelper implements FindMyHelper {
  /** Every request, in order. */
  readonly calls: FakeCall[] = []
  /** Every value a request brought, so a test can prove none of them leaked anywhere else. */
  readonly seen: string[] = []
  /** The next requests fail with this kind, until it is set back to null. */
  fail: HelperErrorKind | null = null
  /** Whether a sign-in needs the code; false signs in at the first step. */
  needsCode = true
  /** Which accounts can sign in (ADR-0084 decision 10). */
  canSignIn = { phone: true, items: true }
  /** What Find Devices lists. */
  deviceList: HelperDevice[] = [{ id: 'device-a', name: 'Device A', location: null }]
  /** Each item's newest report, by item id; an item with none answers null. */
  reports = new Map<string, HelperLocation>()
  /** Where each item's key index stands, by item id: answered as its `aligned`. */
  aligned = new Map<string, { at: string; index: number }>()
  /** The items the last itemReports asked about. */
  asked: HelperItem[] = []
  /** Runs inside a request, before it answers: a test pauses the portal here. */
  during: (() => Promise<void>) | null = null
  #sessions = 0
  /** The half-done sign-ins it holds, each with the codes refused so far, as the helper does. */
  readonly #pending = new Map<string, number>()

  /** How many requests of one kind it got. */
  count(op: FakeCall['op']): number {
    return this.calls.filter((c) => c.op === op).length
  }

  #session(account: AppleAccount): string {
    this.#sessions++
    return `fake-${account}-session-${String(this.#sessions)}`
  }

  async #take(call: FakeCall, values: readonly string[] = []): Promise<void> {
    this.calls.push(call)
    this.seen.push(...values)
    await this.during?.()
    if (this.fail !== null) throw new HelperError(this.fail)
  }

  async version(): Promise<VersionAnswer> {
    await this.#take({ op: 'version' })
    return {
      helper: '0.0.0',
      python: '3.13.0',
      pyicloud: '0.0.0',
      findmy: '0.0.0',
      canSignIn: { ...this.canSignIn },
    }
  }

  async signIn(input: {
    account: AppleAccount
    appleId: string
    password: string
  }): Promise<SignInAnswer> {
    await this.#take({ op: 'signIn', account: input.account }, [input.appleId, input.password])
    if (!this.canSignIn[input.account]) throw new HelperError('unsupported')
    if (!this.needsCode) return { status: 'signed_in', session: this.#session(input.account) }
    const pending = `fake-${input.account}-pending-${String(this.calls.length)}`
    this.#pending.set(pending, 0)
    return { status: 'code_needed', pending, sentTo: 'device' }
  }

  /** A refused code keeps the pending, three in all; then, or for one it never held: `gone`. */
  async submitCode(input: {
    account: AppleAccount
    pending: string
    code: string
  }): Promise<CodeAnswer> {
    await this.#take({ op: 'submitCode', account: input.account }, [input.pending, input.code])
    const refused = this.#pending.get(input.pending)
    if (refused === undefined || !input.pending.startsWith(`fake-${input.account}-`)) {
      throw new HelperError('gone')
    }
    if (input.code !== FAKE_CODE) {
      if (refused + 1 >= 3) this.#pending.delete(input.pending)
      else this.#pending.set(input.pending, refused + 1)
      throw new HelperError('apple-refused')
    }
    this.#pending.delete(input.pending)
    return { session: this.#session(input.account) }
  }

  /** Drops every half-done sign-in, as a helper that started anew holds none. */
  forget(): void {
    this.#pending.clear()
  }

  /** As the helper does: a location for the device asked for only, none for the others. */
  async devices(input: { session: string; deviceId: string | null }): Promise<DevicesAnswer> {
    await this.#take({ op: 'devices', account: 'phone', deviceId: input.deviceId }, [input.session])
    return {
      session: this.#session('phone'),
      devices: this.deviceList.map((d) => ({
        ...d,
        location: d.id === input.deviceId ? d.location : null,
      })),
    }
  }

  async itemReports(input: {
    session: string
    items: readonly HelperItem[]
  }): Promise<ItemReportsAnswer> {
    await this.#take({ op: 'itemReports', account: 'items' }, [input.session])
    this.asked = [...input.items]
    return {
      session: this.#session('items'),
      reports: input.items.map((item) => ({
        id: item.id,
        report: this.reports.get(item.id) ?? null,
        aligned: this.aligned.get(item.id) ?? null,
      })),
    }
  }

  /** A stopped helper starts anew on its next request, holding no half-done sign-in. */
  stop(): Promise<void> {
    this.calls.push({ op: 'stop' })
    this.forget()
    return Promise.resolve()
  }
}

/** A synthetic key: the right shapes, and bytes that are no key of anything. */
export const fakeKey = (n = 1) => ({
  privateKey: Buffer.alloc(28, n).toString('base64'),
  sharedSecret: Buffer.alloc(32, n + 1).toString('base64'),
  secondarySharedSecret: Buffer.alloc(32, n + 2).toString('base64'),
  pairedAt: '2026-01-01T00:00:00.000Z',
  identifier: `00000000-0000-4000-8000-00000000000${String(n % 10)}`,
  model: null,
  alignedAt: null,
  alignedIndex: null,
})
