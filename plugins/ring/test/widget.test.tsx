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
import { dashboard, image, liveEnd, liveStart, type Dashboard } from '../contract.ts'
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
  render(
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

  it('shows the snapshot caption and the recent events in the owner’s time zone', async () => {
    show(new MockCore().handle(dashboard, () => data()))
    await screen.findByText('Snapshot 2:55 PM · 🔋 87%')
    expect(screen.getByText('Side Gate')).toBeTruthy()
    expect(screen.getByText('Updated 2:59 PM')).toBeTruthy()

    const items = within(screen.getByRole('list', { name: 'Recent activity' })).getAllByRole(
      'listitem',
    )
    expect(items).toHaveLength(15)
    expect(items.slice(0, 6).map((li) => li.textContent)).toEqual([
      '🔔Doorbell ringMar 10, 3:00 PM▶',
      '🚶Person detectedMar 10, 2:30 PM▶',
      '🚗Motion · vehicleMar 10, 2:00 PM',
      '📦Motion · package_deliveryMar 10, 1:30 PM▶',
      '📹Live viewMar 10, 1:00 PM',
      '🏃Motion · other_motionMar 10, 12:30 PM',
    ])
    // 8:00 AM on Mar 10 in Tokyo is still Mar 9 in UTC.
    expect(items[14]?.textContent).toBe('🏃MotionMar 10, 8:00 AM')
  })

  it('sends the offer for live view, applies the answer, and ends the session on Stop', async () => {
    vi.stubGlobal('RTCPeerConnection', FakePeer)
    const mock = new MockCore()
      .handle(dashboard, () => data())
      .handle(liveStart, () => ({ session: 'session-7', answer: 'v=0 synthetic answer' }))
      .handle(liveEnd, () => ({ ok: true as const }))
    show(mock)
    await userEvent.click(await screen.findByRole('button', { name: 'Go live' }))
    await screen.findByText('● LIVE')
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
    await vi.waitFor(() => {
      expect(mock.calls.filter((c) => c.action === 'ring.liveEnd')).toEqual([
        { action: 'ring.liveEnd', input: { session: 'session-7' } },
      ])
    })
  })
})
