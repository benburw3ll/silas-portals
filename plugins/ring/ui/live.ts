// Ring live view over WebRTC, straight from the widget's window to Ring. Core only passes the
// offer and Ring's answer along (ring.liveStart), so no video goes through core. Ring's simple
// live view session takes one offer with every ICE candidate in it (no trickle ICE), so the
// offer waits for ICE gathering, at most ICE_WAIT_MS, then goes with whatever was gathered.
//
// What worked on a real doorbell (the M7 spike, Chromium): audio transceiver first, then video,
// both receive-only; gathering completes well within 3 s; Ring answers in about 0.2 s with OPUS
// audio and H.264 video (848x480, ~15 fps); the tracks arrive as two track events, audio first.
import type { CoreClient } from '@widgetbutler/sdk/client'
import { liveEnd, liveStart } from '../contract.ts'

export const ICE_SERVERS: RTCIceServer[] = [{ urls: ['stun:stun.l.google.com:19302'] }]
/** How long the offer waits for ICE gathering before it goes with what it has. */
export const ICE_WAIT_MS = 3_000
/** How long after Ring's answer the connection may take to come up before it counts as failed. */
export const CONNECT_WAIT_MS = 20_000

export interface LiveOptions {
  /** The camera; Ring's first camera when left out. */
  cameraId?: string | undefined
  /** Core's action call: the widget's CoreClient.call, or a stand-in in tests. */
  call: CoreClient['call']
  /** The remote stream, again each time a track joins it (audio, then video). */
  onTrack: (stream: MediaStream) => void
  /** The connection failed after it started; live view has already been stopped. */
  onFailed?: (message: string) => void
  iceWaitMs?: number
  connectWaitMs?: number
}

export interface Live {
  /**
   * Resolves once Ring's answer is applied (the video follows within a second or so), or when
   * stop() came first. Rejects if live view could not start; it has been stopped by then.
   */
  started: Promise<void>
  /**
   * Ends live view: closes the peer connection and ends Ring's session (ring.liveEnd), also when
   * called while it is still starting. Safe to call more than once.
   */
  stop: () => void
}

/** Waits until the connection has gathered its ICE candidates, or `waitMs`, whichever is first. */
export function iceGathered(pc: RTCPeerConnection, waitMs: number): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve()
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      pc.removeEventListener('icegatheringstatechange', check)
      resolve()
    }
    const check = () => {
      if (pc.iceGatheringState === 'complete') done()
    }
    const timer = setTimeout(done, waitMs)
    pc.addEventListener('icegatheringstatechange', check)
  })
}

/** Starts live view of one camera. Call stop() when done, and on unmount. */
export function startLive(opts: LiveOptions): Live {
  const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS })
  let session: string | null = null
  let stopped = false
  let stream: MediaStream | null = null
  let connectTimer: ReturnType<typeof setTimeout> | undefined
  // A function, so checks after an await see a stop() made meanwhile.
  const isStopped = () => stopped

  const endSession = () => {
    if (session === null) return
    const ending = session
    session = null
    // Best effort: Ring ends an abandoned session on its own too.
    opts.call(liveEnd, { session: ending }).catch(() => undefined)
  }
  const stop = () => {
    if (stopped) return
    stopped = true
    clearTimeout(connectTimer)
    pc.ontrack = null
    pc.onconnectionstatechange = null
    pc.close()
    endSession()
  }
  const fail = (message: string) => {
    if (stopped) return
    stop()
    opts.onFailed?.(message)
  }

  pc.ontrack = (e) => {
    // One stream for both tracks: Ring's own when it names one, else one made here.
    stream ??= e.streams[0] ?? new MediaStream()
    if (!stream.getTracks().includes(e.track)) stream.addTrack(e.track)
    opts.onTrack(stream)
  }
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'connected') clearTimeout(connectTimer)
    if (pc.connectionState === 'failed') fail('The connection to the camera failed.')
  }

  const started = (async () => {
    pc.addTransceiver('audio', { direction: 'recvonly' })
    pc.addTransceiver('video', { direction: 'recvonly' })
    await pc.setLocalDescription(await pc.createOffer())
    await iceGathered(pc, opts.iceWaitMs ?? ICE_WAIT_MS)
    if (isStopped()) return
    const offer = pc.localDescription?.sdp
    if (offer === undefined || offer === '') throw new Error('The browser made no WebRTC offer.')
    const answer = await opts.call(liveStart, {
      ...(opts.cameraId === undefined ? {} : { cameraId: opts.cameraId }),
      offer,
    })
    session = answer.session
    // Stopped while Ring was answering: end the session it just started.
    if (isStopped()) {
      endSession()
      return
    }
    await pc.setRemoteDescription({ type: 'answer', sdp: answer.answer })
    if (pc.connectionState !== 'connected') {
      connectTimer = setTimeout(() => {
        fail('The camera did not connect.')
      }, opts.connectWaitMs ?? CONNECT_WAIT_MS)
    }
  })()
  // A failed start ends whatever it got to (the peer connection, Ring's session).
  started.catch(stop)
  return { started, stop }
}
