// A fake Find My helper for every Presence test (O45, O46): it answers from synthetic fixtures
// (Device A, latitude 0 and longitude 0), counts what it was asked, and never starts a
// process or reaches Apple. A test sets what Apple "has" (the devices, the code it
// expects) and what goes wrong next (`fail`). Like the helper, it plays a sound only on one of the
// account's own devices. That the real helper never lists a family member's device is its staged
// self-test's to prove (helper/main.py, `_own_devices_hold`), against a stub in place of Apple.
import {
  HelperError,
  type AppleAccount,
  type CodeAnswer,
  type DevicesAnswer,
  type FindMyHelper,
  type HelperDevice,
  type HelperErrorKind,
  type SessionAnswer,
  type SignInAnswer,
  type VersionAnswer,
} from '../server/apple/helper.ts'

/** The code the fake Apple "sent". */
export const FAKE_CODE = '000000'

/** A device of the fake account's own, with its battery and a location. */
export const fakeDevice = (
  id: string,
  name: string,
  at: Date,
  lat: number | null = 0,
  lon: number | null = 0,
): HelperDevice => ({
  id,
  name,
  kind: 'Phone',
  battery: 80,
  charging: false,
  locatedAt: lat === null ? null : at.toISOString(),
  lat,
  lon,
  canSound: true,
})

/**
 * One request the fake got: its name, its account when it had one, and the device a playSound
 * request named. Never a secret of its input.
 */
export interface FakeCall {
  op: 'version' | 'signIn' | 'submitCode' | 'devices' | 'playSound' | 'touch' | 'stop'
  account?: AppleAccount
  deviceId?: string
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
  canSignIn = { phone: true }
  /** The account's own devices, as Find My lists them. */
  deviceList: HelperDevice[] = [
    fakeDevice('device-a', 'Device A', new Date('2026-01-02T03:00:00.000Z')),
  ]
  /** The devices a sound was played on, by id. */
  readonly played: string[] = []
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

  /** As the helper does: the account's own devices, asked without the family. */
  async devices(input: { session: string }): Promise<DevicesAnswer> {
    await this.#take({ op: 'devices', account: 'phone' }, [input.session])
    return { session: this.#session('phone'), devices: this.deviceList.map((d) => ({ ...d })) }
  }

  /** As the helper does: an id that isn't one of the account's own is refused, unplayed. */
  async playSound(input: { session: string; deviceId: string }): Promise<SessionAnswer> {
    await this.#take({ op: 'playSound', account: 'phone', deviceId: input.deviceId }, [
      input.session,
    ])
    const device = this.deviceList.find((d) => d.id === input.deviceId)
    if (device === undefined) throw new HelperError('bad-answer')
    if (!device.canSound) throw new HelperError('unsupported')
    this.played.push(device.id)
    return { session: this.#session('phone') }
  }

  /** Restores the session: reads no device. */
  async touch(input: { session: string }): Promise<SessionAnswer> {
    await this.#take({ op: 'touch', account: 'phone' }, [input.session])
    return { session: this.#session('phone') }
  }

  /** A stopped helper starts anew on its next request, holding no half-done sign-in. */
  stop(): Promise<void> {
    this.calls.push({ op: 'stop' })
    this.forget()
    return Promise.resolve()
  }
}
