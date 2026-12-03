// The body's test setup (O46): a MockCore answering presence.status and presence.kept from values
// the test controls, and Apple's devices as the contract shapes them. Invented values only:
// Device A, Device B and Device C, at latitude 0 and longitude 0.
import type { ActionContract } from '@silas/sdk'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { render } from '@testing-library/react'
import { kept, status, type AppleDevice, type Kept, type Status } from '../contract.ts'
import Widget from '../ui/index.tsx'

export const MIN = 60_000
export const HOUR = 60 * MIN

/** A time `ms` before now. */
export const ago = (ms: number) => new Date(Date.now() - ms).toISOString()

/** Home for an hour, Device A seen two minutes ago, Apple not signed in. */
export function statusOf(patch: Partial<Status> = {}): Status {
  return {
    home: true,
    since: ago(HOUR),
    paused: false,
    awayAfterMinutes: 12,
    setup: null,
    devices: [{ id: 'Device A', seenAt: ago(2 * MIN) }],
    apple: { state: 'off', since: null, endedAt: null },
    ...patch,
  }
}

/** No device named yet: the search stands in Now's place. */
export const NOT_SET_UP = statusOf({
  home: false,
  since: null,
  setup: 'Find my phone.',
  devices: [],
})

export const SIGNED_IN: Status['apple'] = {
  state: 'signed-in',
  since: ago(5 * 24 * HOUR),
  endedAt: null,
}

const held = (count: number) => ({
  count,
  oldest: count === 0 ? null : ago(3 * HOUR),
  newest: count === 0 ? null : ago(HOUR),
})

export const KEPT: Kept = {
  sightings: held(4),
  changes: held(2),
  fix: held(0),
  itemReports: held(0),
  itemChanges: held(0),
  recent: [
    { kind: 'arrived', at: ago(HOUR), placeId: null },
    { kind: 'left', at: ago(3 * HOUR), placeId: null },
  ],
}

/** One of the owner's Apple devices: Device A, here, at 82%. */
export function deviceOf(patch: Partial<AppleDevice> = {}): AppleDevice {
  return {
    id: 'apple-a',
    name: 'Device A',
    kind: 'Kind A',
    battery: 82,
    charging: false,
    locatedAt: ago(MIN),
    here: true,
    lat: 0,
    lon: 0,
    canSound: true,
    ...patch,
  }
}

/** A core answering the body's reads; a test's own `.handle()` after this replaces one. */
export function coreOf(now: () => Status) {
  return new MockCore().handle(status, () => now()).handle(kept, () => KEPT)
}

/** The inputs of every call to one action, in order. */
export const callsOf = (core: MockCore, action: ActionContract) =>
  core.calls.filter((c) => c.action === action.name).map((c) => c.input)

export const show = (core: MockCore) =>
  render(
    <CoreProvider client={core.client({ plugin: 'presence' })}>
      <Widget />
    </CoreProvider>,
  )
