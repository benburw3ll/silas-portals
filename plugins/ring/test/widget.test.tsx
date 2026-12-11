// @vitest-environment jsdom
// The Ring widget against a mock core, with synthetic cameras, events and a few made-up bytes
// for the snapshot. The owner is in Tokyo (UTC+9), so times shown in UTC would stand out.
import { act, cleanup, render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { WidgetPageContext } from '@silas/ui'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import { clip, Dashboard, dashboard, image, liveEnd, liveStart, takeSnapshot } from '../contract.ts'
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

function show(mock: MockCore, { grown = false }: { grown?: boolean } = {}) {
  mock.owner = { ...mock.owner, timeZone: 'Asia/Tokyo' }
  mock.handle(image, () => ({ type: 'image/jpeg', data: btoa('\xff\xd8\xff\xd9') }))
  client = mock.client({ plugin: 'ring' })
  return render(
    <CoreProvider client={client}>
      <WidgetPageContext.Provider value={{ page: grown }}>
        <Widget />
      </WidgetPageContext.Provider>
    </CoreProvider>,
  )
}

/** A dashboard answer held until `release`: the fresh read, waiting for a due snapshot. */
function held(): { answer: Promise<DashboardIn>; release: (d: DashboardIn) => void } {
  let release: (d: DashboardIn) => void = () => undefined
  const answer = new Promise<DashboardIn>((resolve) => {
    release = resolve
  })
  return { answer, release }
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

  it('opens on the stored still and events, with their age, while the fresh read waits', async () => {
    const fresh = held()
    const mock = new MockCore().handle(dashboard, (input) =>
      input.stored === true ? data({ updatedAt: ago(20) }) : fresh.answer,
    )
    show(mock)
    await screen.findByText('Snapshot 2:55 PM')
    expect(screen.getByText('Side Gate · Battery 87%')).toBeTruthy()
    const list = screen.getByRole('list', { name: 'Recent events' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(3)
    expect(screen.getByText('Stale · 20 min old')).toBeTruthy()
    expect(screen.queryByText('Connecting…')).toBeNull()
    expect(mock.calls.filter((c) => c.action === 'ring.dashboard').map((c) => c.input)).toEqual(
      expect.arrayContaining([{}, { stored: true }]),
    )

    // The fresh read lands: its newer age takes over, and the badge goes.
    fresh.release(data())
    await vi.waitFor(() => {
      expect(screen.queryByText('Stale · 20 min old')).toBeNull()
    })
    expect(screen.getByText('Snapshot 2:55 PM')).toBeTruthy()
  })

  it('says only Connecting… while nothing has been read from Ring yet', async () => {
    const fresh = held()
    const nothing = data({ cameras: [], events: [], updatedAt: null })
    show(
      new MockCore().handle(dashboard, (input) => (input.stored === true ? nothing : fresh.answer)),
    )
    await screen.findByText('Connecting…')
    await screen.findByText('No data yet')
    // Not "no cameras" and no dead buttons: nothing is known yet.
    expect(screen.queryByText('No Ring cameras on this account.')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Live view' })).toBeNull()
    expect(screen.queryByRole('list', { name: 'Recent events' })).toBeNull()
    fresh.release(data())
    await screen.findByText('Snapshot 2:55 PM')
  })

  it('sets Live view, Snapshot and History at the still’s foot, each its own size', async () => {
    const { container } = show(new MockCore().handle(dashboard, () => data()))
    const group = await screen.findByRole('group', { name: 'Camera' })
    const buttons = within(group).getAllByRole('button')
    expect(buttons.map((b) => b.textContent)).toEqual(['Live view', 'Snapshot', 'History'])
    // Normal-size buttons: none stretched across the row.
    for (const b of buttons) {
      expect(b.style.flex).toBe('')
      expect(b.style.width).toBe('')
    }
    // Only Live view is the primary; the others are plain.
    const primary = buttons.map((b) => b.className.includes('primary'))
    expect(primary).toEqual([true, false, false])
    // Right under the still, before the events.
    const still = container.querySelector('[data-ring-still="pane"]')
    const list = screen.getByRole('list', { name: 'Recent events' })
    expect(still?.compareDocumentPosition(group)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(group.compareDocumentPosition(list)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  })

  it('grown, takes the pane’s width at the still’s own shape and lays ten events open', async () => {
    // jsdom makes no object URLs: a clip's video gets an invented one.
    const objectUrls = URL as unknown as Record<string, unknown>
    const had = { create: objectUrls.createObjectURL, revoke: objectUrls.revokeObjectURL }
    objectUrls.createObjectURL = () => 'blob:synthetic-clip'
    objectUrls.revokeObjectURL = () => undefined
    try {
      const mock = new MockCore()
        .handle(dashboard, () => data())
        .handle(clip, () => ({ type: 'video/mp4' as const, data: btoa('synthetic clip') }))
      const { container } = show(mock, { grown: true })
      await screen.findByText('Snapshot 2:55 PM')
      expect(container.querySelector('[data-wb-page="wide"]')).not.toBeNull()
      const still = container.querySelector<HTMLElement>('[data-ring-still="grown"]')
      expect(still?.style.height).toBe('')
      expect(still?.style.aspectRatio).not.toBe('')
      // History's list lies open: ten rows, no History button.
      const rows = () =>
        within(screen.getByRole('list', { name: 'Recent events' })).getAllByRole('listitem')
      expect(rows()).toHaveLength(10)
      expect(screen.queryByRole('button', { name: 'History' })).toBeNull()
      expect(screen.getByRole('button', { name: 'Live view' })).toBeTruthy()
      await userEvent.click(screen.getByRole('button', { name: 'View all →' }))
      expect(rows()).toHaveLength(15)
      // Each row still plays its clip.
      await userEvent.click(within(rows()[1] ?? document.body).getByRole('button'))
      await screen.findByLabelText('Clip: Person detected')
      expect(mock.calls.filter((c) => c.action === 'ring.clip').map((c) => c.input)).toEqual([
        { eventId: events()[1]?.id },
      ])
    } finally {
      objectUrls.createObjectURL = had.create
      objectUrls.revokeObjectURL = had.revoke
    }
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
    // The card is the one action: no second blue button and no dead ones under it (#856).
    for (const name of ['Live view', 'Snapshot', 'History']) {
      expect(screen.queryByRole('button', { name })).toBeNull()
    }
    expect(widest(container)).toBeLessThanOrEqual(340)
  })

  it('ends live view when the console is hidden, and leaves it off when it shows again (SQ-6)', async () => {
    vi.stubGlobal('RTCPeerConnection', FakePeer)
    let started = 0
    const mock = new MockCore()
      .handle(dashboard, () => data())
      .handle(liveStart, () => ({
        session: `session-${String(8 + started++)}`,
        answer: 'v=0 synthetic answer',
      }))
      .handle(liveEnd, () => ({ ok: true as const }))
    show(mock)
    await userEvent.click(await screen.findByRole('button', { name: 'Live view' }))
    await screen.findByText('● LIVE')

    const seen = (state: DocumentVisibilityState) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
      document.dispatchEvent(new Event('visibilitychange'))
    }
    try {
      act(() => {
        seen('hidden')
      })
      act(() => {
        seen('visible')
      })
    } finally {
      // The document's own getter again, on its prototype.
      Reflect.deleteProperty(document, 'visibilityState')
    }
    expect(FakePeer.last?.closed).toBe(true)
    await screen.findByRole('button', { name: 'Live view' })
    expect(screen.queryByText('● LIVE')).toBeNull()
    await vi.waitFor(() => {
      expect(mock.calls.filter((c) => c.action === 'ring.liveEnd')).toEqual([
        { action: 'ring.liveEnd', input: { session: 'session-8' } },
      ])
    })
    expect(mock.calls.filter((c) => c.action === 'ring.liveStart')).toHaveLength(1)

    // The shell's hotkey hides the window without a visibilitychange, saying so with wb:hidden.
    await userEvent.click(screen.getByRole('button', { name: 'Live view' }))
    await screen.findByText('● LIVE')
    act(() => {
      window.dispatchEvent(new Event('wb:hidden'))
    })
    expect(FakePeer.last?.closed).toBe(true)
    await screen.findByRole('button', { name: 'Live view' })
    await vi.waitFor(() => {
      expect(mock.calls.filter((c) => c.action === 'ring.liveEnd').map((c) => c.input)).toEqual([
        { session: 'session-8' },
        { session: 'session-9' },
      ])
    })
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
