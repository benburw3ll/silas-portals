// @vitest-environment jsdom
// The Ring widget against a mock core, with synthetic cameras, events and a few made-up bytes
// for the snapshot. The owner is in Tokyo (UTC+9), so times shown in UTC would stand out.
import { cleanup, render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { WidgetCompactContext } from '@silas/ui'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import { Dashboard, dashboard, image, liveEnd, liveStart, takeSnapshot } from '../contract.ts'
import { latestStill } from '../glance.ts'
import Widget from '../ui/index.tsx'

type DashboardIn = z.input<typeof Dashboard>

// 3:00 PM on Mar 10 in Tokyo; 6:00 AM in UTC.
const NOW = new Date('2026-03-10T06:00:00.000Z')
const CAMERA = '4100000000000001'
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString()

/** 16 synthetic events, newest first, half an hour apart: the widget shows 15. */
function events(): DashboardIn['events'] {
  const first: [string, string | null, string | null][] = [
    ['ding', null, 'ready'],
    ['motion', 'human', 'ready'],
    ['motion', 'vehicle', null],
    ['motion', 'package_delivery', 'ready'],
    ['on_demand', null, null],
    ['motion', 'other_motion', null],
  ]
  return Array.from({ length: 16 }, (_, i) => {
    const [kind, detection, recording] = first[i] ?? ['motion', null, null]
    const id = String(7_000_000_000_000_000_000n + BigInt(i))
    return { id, cameraId: CAMERA, kind, detection, at: ago(i * 30), recording }
  })
}

function data(over: Partial<DashboardIn> = {}): DashboardIn {
  return {
    connection: { status: 'ok', since: ago(600), message: null },
    cameras: [
      {
        id: CAMERA,
        name: 'Side Gate',
        model: 'Doorbell 2',
        battery: 87,
        onBattery: true,
        snapshot: { cameraId: CAMERA, id: 'a'.repeat(64), takenAt: ago(5) },
      },
    ],
    events: events(),
    updatedAt: ago(1),
    ...over,
  }
}

let client: CoreClient | undefined
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
})
afterEach(() => {
  cleanup()
  client?.close()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function show(mock: MockCore) {
  mock.owner = { ...mock.owner, timeZone: 'Asia/Tokyo' }
  mock.handle(image, () => ({ type: 'image/jpeg', data: btoa('\xff\xd8\xff\xd9') }))
  client = mock.client({ plugin: 'ring' })
  return render(
    <CoreProvider client={client}>
      <Widget />
    </CoreProvider>,
  )
}

/** Just enough of RTCPeerConnection (jsdom has none): ICE gathering completes at once. */
class FakePeer {
  static last: FakePeer | undefined
  localDescription: { type: string; sdp: string } | null = null
  remoteDescription: RTCSessionDescriptionInit | null = null
  iceGatheringState: RTCIceGatheringState = 'complete'
  connectionState: RTCPeerConnectionState = 'new'
  closed = false
  ontrack: unknown = null
  onconnectionstatechange: unknown = null
  constructor() {
    FakePeer.last = this
  }
  addTransceiver(): void {
    // Nothing to record here.
  }
  createOffer() {
    return Promise.resolve({ type: 'offer', sdp: 'v=0 synthetic offer' })
  }
  setLocalDescription(d: { type: string; sdp: string }) {
    this.localDescription = { ...d, sdp: `${d.sdp}\r\na=candidate:1 1 udp 1 192.0.2.10 9 typ host` }
    return Promise.resolve()
  }
  setRemoteDescription(d: RTCSessionDescriptionInit) {
    this.remoteDescription = d
    return Promise.resolve()
  }
  addEventListener(): void {
    // Gathering is already complete.
  }
  removeEventListener(): void {
    // Nothing was added.
  }
  close(): void {
    this.closed = true
  }
}

describe('the Ring widget', () => {
  it('folds to the battery and the latest event, with no picture or chart', async () => {
    const mock = new MockCore().handle(dashboard, () => {
      const folded = data()
      const camera = folded.cameras[0]
      if (camera !== undefined) camera.name = 'Example Door'
      return folded
    })
    mock.owner = { ...mock.owner, timeZone: 'Asia/Tokyo' }
    client = mock.client({ plugin: 'ring' })
    const { container } = render(
      <CoreProvider client={client}>
        <WidgetCompactContext.Provider
          value={{ setting: 'on', defaultOn: true, expanded: false, reducedMotion: true }}
        >
          <Widget />
        </WidgetCompactContext.Provider>
      </CoreProvider>,
    )
    await screen.findByText('87%')
    expect(screen.getByText('Doorbell ring · Mar 10, 3:00 PM')).toBeTruthy()
    expect(container.querySelector('[data-wb-body]')).toBeNull()
    expect(container.querySelector('svg, img, video')).toBeNull()
  })

  it('shows the still, the camera and battery line and the three latest events', async () => {
    show(new MockCore().handle(dashboard, () => data()))
    await screen.findByText('Snapshot 2:55 PM')
    // The scene's still view (#388) captions it through the same function, with the same blob.
    const still = latestStill(Dashboard.parse(data()), NOW, 'Asia/Tokyo')
    expect(still).toEqual({
      blob: 'a'.repeat(64),
      caption: 'Snapshot 2:55 PM',
      state: 'Doorbell ring · Mar 10, 3:00 PM',
    })
    expect(screen.getByText(still.caption)).toBeTruthy()
    expect(screen.getByText('Side Gate · Battery 87%')).toBeTruthy()
    expect(screen.getByText('Side Gate')).toBeTruthy()
    expect(screen.queryByText('Live')).toBeNull()

    const rows = () =>
      within(screen.getByRole('list', { name: 'Recent events' })).getAllByRole('listitem')
    // Times in the owner's zone, the date left out for today's.
    expect(rows().map((li) => li.textContent)).toEqual([
      '🔔Doorbell ring3:00 PM▶',
      '🚶Person detected2:30 PM▶',
      '🚗Motion · vehicle2:00 PM',
    ])
    await userEvent.click(screen.getByRole('button', { name: 'View all →' }))
    expect(rows()).toHaveLength(15)
    // 8:00 AM on Mar 10 in Tokyo is still Mar 9 in UTC.
    expect(rows()[14]?.textContent).toBe('🏃Motion8:00 AM')
    await userEvent.click(screen.getByRole('button', { name: 'Show less' }))
    expect(rows()).toHaveLength(3)
  })

  it('shows three of five events, and all five behind View all or History', async () => {
    show(new MockCore().handle(dashboard, () => data({ events: events().slice(0, 5) })))
    const list = await screen.findByRole('list', { name: 'Recent events' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(3)
    await userEvent.click(screen.getByRole('button', { name: 'View all →' }))
    expect(within(list).getAllByRole('listitem')).toHaveLength(5)
    await userEvent.click(screen.getByRole('button', { name: 'Show less' }))
    expect(within(list).getAllByRole('listitem')).toHaveLength(3)
    await userEvent.click(screen.getByRole('button', { name: 'History' }))
    expect(within(list).getAllByRole('listitem')).toHaveLength(5)
  })

  it('has Live view, Snapshot and History, and Snapshot wakes the camera', async () => {
    const mock = new MockCore()
      .handle(dashboard, () => data())
      .handle(takeSnapshot, () => ({ cameraId: CAMERA, id: 'b'.repeat(64), takenAt: ago(0) }))
    show(mock)
    const liveView = await screen.findByRole<HTMLButtonElement>('button', { name: 'Live view' })
    expect(liveView.disabled).toBe(false)
    expect(screen.getByRole('button', { name: 'History' })).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Snapshot' }))
    await vi.waitFor(() => {
      expect(mock.calls.filter((c) => c.action === 'ring.takeSnapshot')).toEqual([
        { action: 'ring.takeSnapshot', input: { cameraId: CAMERA } },
      ])
    })
  })

  it('puts the down note in the still’s place, turns Live view off, no width over 340 px', async () => {
    const down = data({
      connection: { status: 'down', since: ago(3), message: 'Example outage.' },
    })
    const { container } = show(new MockCore().handle(dashboard, () => down))
    await screen.findByText('Example outage.')
    expect(screen.getByText('Ring offline · retrying')).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Live view' }).disabled).toBe(true)
    expect(screen.getByRole('button', { name: 'Snapshot' })).toBeTruthy()
    expect(screen.queryByText('Snapshot 2:55 PM')).toBeNull()
    expect(widest(container)).toBeLessThanOrEqual(340)
  })

  it('puts the sign-in card in the still’s place, with no fixed width over 340 px', async () => {
    const out = data({
      connection: { status: 'reauth_needed', since: ago(3), message: null },
    })
    const { container } = show(new MockCore().handle(dashboard, () => out))
    await screen.findByText('Ring needs you to sign in again')
    expect(screen.queryByText('Snapshot 2:55 PM')).toBeNull()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Live view' }).disabled).toBe(true)
    expect(widest(container)).toBeLessThanOrEqual(340)
  })

  it('runs live view with the Live chip and Stop as the one primary, then ends it', async () => {
    vi.stubGlobal('RTCPeerConnection', FakePeer)
    const mock = new MockCore()
      .handle(dashboard, () => data())
      .handle(liveStart, () => ({ session: 'session-7', answer: 'v=0 synthetic answer' }))
      .handle(liveEnd, () => ({ ok: true as const }))
    show(mock)
    await userEvent.click(await screen.findByRole('button', { name: 'Live view' }))
    await screen.findByText('● LIVE')
    expect(screen.getByText('Live')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Live view' })).toBeNull()
    expect(mock.calls.find((c) => c.action === 'ring.liveStart')?.input).toEqual({
      cameraId: CAMERA,
      offer: 'v=0 synthetic offer\r\na=candidate:1 1 udp 1 192.0.2.10 9 typ host',
    })
    expect(FakePeer.last?.remoteDescription).toEqual({
      type: 'answer',
      sdp: 'v=0 synthetic answer',
    })

    await userEvent.click(screen.getByRole('button', { name: '■ Stop' }))
    expect(FakePeer.last?.closed).toBe(true)
    expect(screen.queryByText('Live')).toBeNull()
    await vi.waitFor(() => {
      expect(mock.calls.filter((c) => c.action === 'ring.liveEnd')).toEqual([
        { action: 'ring.liveEnd', input: { session: 'session-7' } },
      ])
    })
  })
})

/**
 * The widest fixed width any element sets, in pixels. jsdom lays nothing out (scrollWidth is 0),
 * so this stands in for "nothing overflows": no element asks for more than the frame's 340.
 */
function widest(root: Element): number {
  let most = 0
  for (const el of root.querySelectorAll<HTMLElement>('*')) {
    for (const v of [el.style.width, el.style.minWidth]) {
      const px = /^(\d+(?:\.\d+)?)px$/.exec(v)
      if (px?.[1] !== undefined) most = Math.max(most, Number(px[1]))
    }
  }
  return most
}
