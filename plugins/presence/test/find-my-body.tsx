// The Find My body's test setup (#1374, #1375, #1377, #1379): a MockCore that answers the body's
// reads from a FindMy view and an item list the test controls. Invented values only: Place A at
// made-up coordinates (which must never reach the screen), Device A, Item A and Item B.
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { render } from '@testing-library/react'
import {
  findMy,
  items,
  kept,
  places,
  status,
  type FindMy,
  type Item,
  type Kept,
  type Place,
  type Status,
} from '../contract.ts'
import Widget from '../ui/index.tsx'

export const PLACE_A: Place = {
  id: 'place-a',
  label: 'Place A',
  lat: 0.123456,
  lon: 0.654321,
  radiusM: 150,
  home: false,
}

/** A time `ms` before now. */
export const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
export const MIN = 60_000
export const HOUR = 60 * MIN

export function findMyOf(
  patch: {
    helper?: boolean
    phone?: Partial<FindMy['phone']>
    items?: Partial<FindMy['items']>
  } = {},
): FindMy {
  return {
    helper: patch.helper ?? true,
    phone: {
      state: 'off',
      canSignIn: true,
      deviceId: null,
      minutes: 10,
      last: null,
      seenAt: null,
      pulledAt: null,
      error: null,
      ...patch.phone,
    },
    items: {
      state: 'off',
      canSignIn: true,
      minutes: 20,
      keys: 0,
      askedAt: null,
      error: null,
      ...patch.items,
    },
  }
}

export const statusOf = (fm: FindMy): Status => ({
  home: true,
  since: ago(HOUR),
  paused: false,
  awayAfterMinutes: 12,
  setup: null,
  apple: { phone: fm.phone.state, items: fm.items.state },
})

const held = (count: number) => ({
  count,
  oldest: count === 0 ? null : ago(3 * HOUR),
  newest: count === 0 ? null : ago(2 * HOUR),
})

export const KEPT: Kept = {
  sightings: held(0),
  changes: held(0),
  fix: held(1),
  itemReports: held(1),
  itemChanges: held(2),
  recent: [],
}

/** A core answering the body's reads; a test's own `.handle()` after this replaces one. */
export function coreOf(fm: () => FindMy, list: () => Item[] = () => [], named = [PLACE_A]) {
  return new MockCore()
    .handle(status, () => statusOf(fm()))
    .handle(kept, () => KEPT)
    .handle(places, () => ({ places: named }))
    .handle(findMy, () => fm())
    .handle(items, () => ({ items: list() }))
}

export const show = (core: MockCore) =>
  render(
    <CoreProvider client={core.client({ plugin: 'presence' })}>
      <Widget />
    </CoreProvider>,
  )
