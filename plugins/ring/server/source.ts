// Where the plugin reads Ring from: core's own ring-client-api client (ring-client.ts), or a fake
// one in tests.
import type { PluginContext } from '@silas/sdk'

export type Fetch = typeof fetch

/** A time as UTC ISO, or null when it isn't one. */
export function isoOrNull(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  const t = Date.parse(value)
  return Number.isNaN(t) ? null : new Date(t).toISOString()
}

export interface SourceCamera {
  id: string
  name: string
  model: string | null
  battery: number | null
  onBattery: boolean
}

export interface SourceEvent {
  id: string
  cameraId: string
  kind: string
  detection: string | null
  /** UTC ISO. */
  at: string
  recording: string | null
}

export interface SourcePhoto {
  /** JPEG bytes. */
  data: Uint8Array
  /** When the camera took it. */
  takenAt: Date
}

export interface LiveSession {
  session: string
  answer: string
}

export interface RingSource {
  cameras(ctx: PluginContext): Promise<SourceCamera[]>
  /** The camera's latest events, newest first. */
  history(ctx: PluginContext, camera: SourceCamera, limit: number): Promise<SourceEvent[]>
  /** A fresh snapshot from the camera (the plugin decides when it's due); null when there's none. */
  snapshot(ctx: PluginContext, camera: SourceCamera): Promise<SourcePhoto | null>
  /** The event's recorded clip (MP4), or null when Ring has none (no Ring Protect). */
  clip(ctx: PluginContext, cameraId: string, eventId: string): Promise<Uint8Array | null>
  /** Live view over WebRTC. */
  liveStart?(ctx: PluginContext, cameraId: string, offer: string): Promise<LiveSession>
  liveEnd?(ctx: PluginContext, session: string): Promise<void>
  /** Ends live sessions left over for too long. */
  sweep?(ctx: PluginContext): Promise<void>
}

/**
 * Ring can't be reached, or won't let us in. `status` is the connection's new state; the
 * message is short and safe to show (no tokens, no URLs). `waiting`: no call was made, as the
 * client waits out its backoff after real failures; the last of those is still the news (#1501).
 */
export class SourceError extends Error {
  override name = 'SourceError'
  readonly status: 'down' | 'signed_out' | 'reauth_needed'
  readonly waiting: boolean
  constructor(status: SourceError['status'], message: string, opts: { waiting?: boolean } = {}) {
    super(message)
    this.status = status
    this.waiting = opts.waiting ?? false
  }
}

/** Something the camera couldn't do (a snapshot, a clip) while the connection itself is fine. */
export class CameraError extends Error {
  override name = 'CameraError'
}
