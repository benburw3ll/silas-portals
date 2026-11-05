// Where the plugin reads Ring from. In shadow mode that's v0.1's Ring server (legacy.ts), which
// holds the only Ring client until the cutover; in write mode it's core's own ring-client-api
// client (ring-client.ts).
import type { PluginContext } from '@widgetbutler/sdk'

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
  /** What events it reads are marked with. */
  readonly name: 'v0.1' | 'core'
  cameras(ctx: PluginContext): Promise<SourceCamera[]>
  /** The camera's latest events, newest first. */
  history(ctx: PluginContext, camera: SourceCamera, limit: number): Promise<SourceEvent[]>
  /**
   * A snapshot. With `force`, a fresh one from the camera; without, v0.1's server answers with
   * its cached one, and core's client asks the camera (the plugin decides when it's due).
   * Null when there's none to be had (v0.1 has none yet).
   */
  snapshot(
    ctx: PluginContext,
    camera: SourceCamera,
    opts: { force: boolean },
  ): Promise<SourcePhoto | null>
  /** The event's recorded clip (MP4), or null when Ring has none (no Ring Protect). */
  clip(ctx: PluginContext, cameraId: string, eventId: string): Promise<Uint8Array | null>
  /** Live view over WebRTC; core's client only. */
  liveStart?(ctx: PluginContext, cameraId: string, offer: string): Promise<LiveSession>
  liveEnd?(ctx: PluginContext, session: string): Promise<void>
  /** Ends live sessions left over for too long. */
  sweep?(ctx: PluginContext): Promise<void>
}

/**
 * Ring can't be reached, or won't let us in. `status` is the connection's new state; the
 * message is short and safe to show (no tokens, no URLs).
 */
export class SourceError extends Error {
  override name = 'SourceError'
  readonly status: 'down' | 'signed_out' | 'reauth_needed'
  constructor(status: SourceError['status'], message: string) {
    super(message)
    this.status = status
  }
}

/** Something the camera couldn't do (a snapshot, a clip) while the connection itself is fine. */
export class CameraError extends Error {
  override name = 'CameraError'
}
