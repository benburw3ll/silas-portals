// Ring's words and times, and its glance view (#388): the latest still, built by the same function
// the server's `glance` hook and the widget's still caption use, so the scene and the widget can't
// drift. Widget-safe: no Node, no React.
import type { StillGlance } from '@silas/sdk'
import type { Dashboard, RingEvent } from './contract.ts'

type Camera = Dashboard['cameras'][number]

/** Intl puts a narrow no-break space before AM/PM in some versions; v0.1 has a plain one. */
const plain = (s: string) => s.replaceAll(' ', ' ')
const inZone = (timeZone: string | undefined) => (timeZone === undefined ? {} : { timeZone })

/** "3:05 PM", in the owner's time zone. */
export function clockTime(iso: string, timeZone?: string): string {
  const d = new Date(iso)
  return plain(
    d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', ...inZone(timeZone) }),
  )
}

/** "Nov 4, 3:05 PM", in the owner's time zone, as v0.1 lists events. */
export function eventTime(iso: string, timeZone?: string): string {
  return plain(
    new Date(iso).toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      ...inZone(timeZone),
    }),
  )
}

const dayOf = (d: Date, timeZone: string | undefined) =>
  d.toLocaleDateString('en-CA', inZone(timeZone))

/** "3:05 PM" when `iso` is today in the owner's zone, else "Nov 4, 3:05 PM". */
export function shortTime(iso: string, now: Date, timeZone?: string): string {
  const today = dayOf(new Date(iso), timeZone) === dayOf(now, timeZone)
  return today ? clockTime(iso, timeZone) : eventTime(iso, timeZone)
}

/** The still's caption: "Snapshot 3:05 PM", with the date when the snapshot isn't today's. */
export function snapshotCaption(camera: Camera, now: Date, timeZone?: string): string {
  return camera.snapshot === null
    ? ''
    : `Snapshot ${shortTime(camera.snapshot.takenAt, now, timeZone)}`
}

export const isPerson = (detection: string) => detection === 'human' || detection === 'person'

/** v0.1's event label: "Doorbell ring", "Live view", "Person detected", "Motion · vehicle"... */
export function eventLabel(e: Pick<RingEvent, 'kind' | 'detection'>): string {
  if (e.kind === 'ding') return 'Doorbell ring'
  if (e.kind === 'on_demand') return 'Live view'
  const d = e.detection ?? ''
  if (isPerson(d)) return 'Person detected'
  return d === '' ? 'Motion' : `Motion · ${d}`
}

/** Ring's one glance view: the first camera's latest still. */
export const RING_STILL_VIEW = 'still'

/**
 * The latest still: the first camera's snapshot blob, its caption as the widget shows it, and the
 * latest event (or "Quiet") as its state. No still yet: a null blob and "No snapshot yet".
 */
export function latestStill(data: Dashboard, now: Date, timeZone?: string): StillGlance {
  const camera = data.cameras[0]
  const latest = data.events[0]
  const state =
    latest === undefined ? 'Quiet' : `${eventLabel(latest)} · ${eventTime(latest.at, timeZone)}`
  if (camera?.snapshot == null) return { blob: null, caption: 'No snapshot yet', state }
  return { blob: camera.snapshot.id, caption: snapshotCaption(camera, now, timeZone), state }
}
