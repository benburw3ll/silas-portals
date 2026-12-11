// Ring's widget (#357, docs/design/v1-screens.md section 2): the header's status line is the first
// camera's name and battery, with a "Live" chip while live view runs; the body is the camera's
// latest still with three buttons at its foot, Live view (the one primary), Snapshot (wakes the
// camera for a new one) and History, then the three latest events (the rest of the fifteen behind
// "View all"). Live view (WebRTC, ./live.ts) and clips play inside the widget, in the still's
// place, and the widget widens while one plays (the shell fits its window to it). When Ring is
// down or wants a sign-in, its note or the sign-in card (Ring's email, password and 2FA code)
// takes the still's place. While a fresh dashboard is on its way (it may wait for a due snapshot),
// the body shows what is stored, with its age (#1301). In the grown console (ADR-0069) the still
// takes the pane's width at its own aspect ratio and ten events lie open under it, so History
// needs no button there.
import { CoreError } from '@silas/sdk/client'
import { useAction, useConnection, useCore, useOwner, useQuery } from '@silas/sdk/react'
import {
  Button,
  Card,
  Chip,
  COMPACT_STATE_TEXT,
  COMPACT_STATE_TONE,
  StaleBadge,
  useNow,
  useWidgetPage,
  WidgetFrame,
  type CompactLine,
  type Tone,
} from '@silas/ui'
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import {
  clip,
  dashboard,
  image,
  signIn,
  takeSnapshot,
  updated,
  type Dashboard,
  type RingEvent,
} from '../contract.ts'
import { eventLabel, eventTime, isPerson, latestStill, shortTime } from '../glance.ts'
import { startLive, type Live } from './live.ts'

type Camera = Dashboard['cameras'][number]

/** v0.1's width. */
const WIDTH = 340
/** The width while live view or a clip plays, if the owner keeps it large. */
const WIDE = 640
/** Under this battery level, in percent, the status line says a charge is due. */
const LOW_BATTERY = 20
/** Events shown before "View all". */
const SHOWN = 3
/** Events shown before "View all" in the grown console, where History's list lies open. */
const SHOWN_GROWN = 10
/** Events the widget lists at most (the dashboard's fifteen). */
const MOST = 15
/** Live view and clips are 16:9 (Ring's live view comes at 848x480). */
const videoHeight = (width: number) => Math.round((width * 9) / 16)

const muted: CSSProperties = { margin: '6px 4px 0', fontSize: 11, color: 'var(--wb-text-muted)' }
const toneText = (t: Tone): CSSProperties => ({ color: `var(--wb-tone-${t}-to)` })
const fill: CSSProperties = {
  position: 'absolute',
  inset: 0,
  width: '100%',
  height: '100%',
  objectFit: 'cover',
}
const centred: CSSProperties = {
  position: 'absolute',
  inset: 0,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: '0 16px',
  textAlign: 'center',
  fontSize: 12,
  color: 'rgb(255 255 255 / 0.53)',
}
const field: CSSProperties = {
  display: 'block',
  boxSizing: 'border-box',
  width: '100%',
  marginTop: 3,
  padding: '6px 10px',
  borderRadius: 10,
  border: '1px solid var(--wb-control-border)',
  background: 'var(--wb-track)',
  color: 'var(--wb-text)',
  font: 'inherit',
}
const row: CSSProperties = { display: 'flex', alignItems: 'center', gap: 6, marginTop: 8 }

// ---------------------------------------------------------------------------------------------
// Words and times, as v0.1 shows them

/** v0.1's event icon. */
export function eventIcon(e: Pick<RingEvent, 'kind' | 'detection'>): string {
  if (e.kind === 'ding') return '🔔'
  if (e.kind === 'on_demand') return '📹'
  const d = (e.detection ?? '').toLowerCase()
  if (isPerson(d)) return '🚶'
  if (d.includes('vehicle')) return '🚗'
  if (d.includes('package')) return '📦'
  return '🏃'
}

/** An action's own message for an expected failure (or core being away), else `fallback`. */
export function failureText(err: unknown, fallback: string): string {
  if (!(err instanceof CoreError)) return fallback
  const expected = err.status === 0 || err.status === 503 || (err.status >= 400 && err.status < 500)
  return expected && err.code !== 'invalid_input' ? err.message : fallback
}

/**
 * The header's status line: the first camera's name and battery ("Front door · Battery 82%"),
 * "Connecting…", or what's wrong with the connection.
 */
export function statusLine(data: Dashboard | undefined): { text: string; tone: Tone } {
  if (data === undefined) return { text: 'Connecting…', tone: 'neutral' }
  switch (data.connection.status) {
    case 'ok': {
      const camera = data.cameras[0]
      if (camera === undefined) {
        return { text: data.updatedAt === null ? 'Connecting…' : 'No cameras', tone: 'neutral' }
      }
      const battery =
        camera.battery === null ? '' : ` · Battery ${String(Math.round(camera.battery))}%`
      // A low battery waits on the owner (a charge), so the line takes the amber for that.
      const low = camera.battery !== null && camera.battery < LOW_BATTERY
      return { text: `${camera.name}${battery}`, tone: low ? 'warn' : 'neutral' }
    }
    case 'down':
      return { text: 'Ring offline · retrying', tone: 'warn' }
    case 'reauth_needed':
      return { text: 'Sign-in needed', tone: 'warn' }
    case 'signed_out':
      // No sign-in stored: the sign-in card below asks for the connection (#236).
      return { text: 'Not connected', tone: 'neutral' }
  }
}

/**
 * The compact line (#295, docs/design/v1-screens.md): the first camera's battery, and the latest
 * event or "Quiet". Never a picture.
 */
function compactLine(
  data: Dashboard | undefined,
  failed: boolean,
  offline: boolean,
  timeZone?: string,
): CompactLine {
  if (offline) {
    return { value: '--', state: COMPACT_STATE_TEXT.offline, tone: COMPACT_STATE_TONE.offline }
  }
  if (data === undefined) {
    return failed
      ? { value: '--', state: COMPACT_STATE_TEXT.failing, tone: COMPACT_STATE_TONE.failing }
      : { value: '--' }
  }
  switch (data.connection.status) {
    case 'down':
      return { value: '--', state: COMPACT_STATE_TEXT.failing, tone: COMPACT_STATE_TONE.failing }
    case 'reauth_needed':
    case 'signed_out':
      return {
        value: '--',
        state: COMPACT_STATE_TEXT.needsSetup,
        tone: COMPACT_STATE_TONE.needsSetup,
      }
    case 'ok':
      break
  }
  const battery = data.cameras[0]?.battery
  const value = battery == null ? '--' : `${String(Math.round(battery))}%`
  const latest = data.events[0]
  if (latest === undefined) return { value, state: 'Quiet', tone: 'good' }
  return {
    value,
    state: `${eventLabel(latest)} · ${eventTime(latest.at, timeZone)}`,
    tone: 'good',
  }
}

// ---------------------------------------------------------------------------------------------
// The widget

export default function Widget() {
  // The server fetches a snapshot only when one is due, so polling the dashboard is cheap.
  const query = useQuery(dashboard, {}, { refreshOn: [updated], refetchIntervalMs: 30_000 })
  // What is stored, at once (#1301): the body opens on the last still and events while the fresh
  // read waits for a due snapshot. No read of Ring; asked only until the fresh one has answered,
  // and shown only once Ring has been read at all, so nothing never reads as "no cameras".
  const stored = useQuery(dashboard, { stored: true }, { enabled: query.data === undefined })
  const kept = stored.data?.updatedAt == null ? undefined : stored.data
  const { page } = useWidgetPage()
  const offline = useConnection() === 'offline'
  const timeZone = useOwner()?.timeZone
  const now = useNow()
  const live = useLive()
  const snapshot = useAction(takeSnapshot, { invalidates: [dashboard] })
  const [clipOf, setClipOf] = useState<RingEvent | null>(null)
  const [large, setLarge] = useState(true)
  const [all, setAll] = useState(false)

  const data = query.data ?? kept
  const camera = data?.cameras[0]
  const status = data?.connection.status
  const liveOn = live.state.status === 'starting' || live.state.status === 'on'
  const canLive = data !== undefined && camera !== undefined && status === 'ok' && !liveOn
  const playing = live.state.status !== 'off' || clipOf !== null
  const width = playing && large ? WIDE : WIDTH
  const line = statusLine(data)
  // Ring down or signed out: its note or the sign-in card takes the still's place.
  const troubled = status === 'down' || status === 'reauth_needed' || status === 'signed_out'
  // Ring wants a sign-in: its card is the body's one action, so no button row and no age badge.
  const signingIn = status === 'reauth_needed' || status === 'signed_out'
  const shownEvents = page ? SHOWN_GROWN : SHOWN
  const moreEvents = (data?.events.length ?? 0) > shownEvents

  const goLive = () => {
    if (!canLive) return
    setClipOf(null)
    live.start(camera.id)
  }
  const play = (e: RingEvent) => {
    live.stop()
    setClipOf(e)
  }
  const size = (
    <Button
      aria-pressed={large}
      onClick={() => {
        setLarge(!large)
      }}
    >
      {large ? '⤡ Smaller' : '⤢ Larger'}
    </Button>
  )

  return (
    <WidgetFrame
      family="glass"
      title="Ring"
      width={width}
      page={page ? 'wide' : undefined}
      compact={compactLine(data, query.error !== null, offline, timeZone)}
      subtitle={<span style={toneText(line.tone)}>{line.text}</span>}
      actions={
        <>
          {!signingIn && (
            <StaleBadge
              updatedAt={data?.updatedAt == null ? null : new Date(data.updatedAt)}
              staleAfterMs={5 * 60_000}
              offline={offline}
              now={now}
            />
          )}
          {live.state.status === 'on' && <Chip tone="info">Live</Chip>}
        </>
      }
    >
      {query.error !== null && (
        <p role="alert" style={{ ...muted, ...toneText('warn') }}>
          {query.error.message}
        </p>
      )}
      {live.state.status !== 'off' ? (
        <LiveView
          state={live.state}
          name={camera?.name ?? 'Camera'}
          width={width}
          size={size}
          onStop={live.stop}
        />
      ) : clipOf !== null ? (
        <ClipView
          key={clipOf.id}
          event={clipOf}
          timeZone={timeZone}
          width={width}
          size={size}
          onClose={() => {
            setClipOf(null)
          }}
        />
      ) : data !== undefined && troubled ? (
        <ConnectionNote data={data} />
      ) : camera !== undefined ? (
        <CameraCard
          camera={camera}
          caption={data === undefined ? '' : latestStill(data, now, timeZone).caption}
          ok={status === 'ok'}
          grown={page}
          onClick={canLive ? goLive : undefined}
        />
      ) : (
        data !== undefined &&
        status === 'ok' && <p style={muted}>No Ring cameras on this account.</p>
      )}
      {data !== undefined && !signingIn && (
        // At the picture's foot, each its own size. One primary action per view: while live view
        // runs, its Stop is the primary. In the grown console History's list is already open.
        <div role="group" aria-label="Camera" style={{ ...row, marginTop: 10 }}>
          {!liveOn && (
            <Button variant="primary" disabled={!canLive} onClick={goLive}>
              Live view
            </Button>
          )}
          <Button
            disabled={camera === undefined || snapshot.isPending}
            onClick={() => {
              if (camera !== undefined) snapshot.mutate({ cameraId: camera.id })
            }}
          >
            Snapshot
          </Button>
          {!page && (
            <Button
              aria-expanded={all}
              disabled={!moreEvents}
              onClick={() => {
                setAll(!all)
              }}
            >
              History
            </Button>
          )}
        </div>
      )}
      {snapshot.isPending && (
        <p role="status" style={muted}>
          Waking the camera for a new snapshot…
        </p>
      )}
      {snapshot.error !== null && (
        <p role="alert" style={{ ...muted, ...toneText('warn') }}>
          {failureText(snapshot.error, 'The camera could not take a snapshot.')}
        </p>
      )}
      {data !== undefined && (data.events.length > 0 || status === 'ok') && (
        <RecentEvents
          events={data.events}
          shown={shownEvents}
          all={all}
          // The pane keeps the long list in a box of its own; the grown console has the room.
          scroll={!page}
          onAll={setAll}
          timeZone={timeZone}
          now={now}
          playing={clipOf?.id ?? null}
          onPlay={play}
        />
      )}
    </WidgetFrame>
  )
}

/** A line for Ring being down, or the sign-in card when Ring wants a new sign-in. */
function ConnectionNote({ data }: { data: Dashboard }) {
  const { status, message } = data.connection
  if (status === 'down') {
    return (
      <p role="status" style={{ ...muted, margin: '0 4px 8px' }}>
        {message ?? 'Can’t reach Ring.'}
      </p>
    )
  }
  if (status !== 'reauth_needed' && status !== 'signed_out') return null
  // No sign-in stored asks calmly for the connection; a refused one is trouble (#236).
  return <SignInCard connect={status === 'signed_out'} />
}

// ---------------------------------------------------------------------------------------------
// The camera card

/** Image types a snapshot may claim; anything else shows as a JPEG. */
const IMAGE_TYPE = /^image\/[\w.+-]+$/
const NO_ID = '0'.repeat(64)

/**
 * The snapshot blob as a data URL, loaded through ring.image and cached by its id. While the next
 * one loads, the last one stays.
 */
function useSnapshot(id: string | null): { src: string | null; failed: boolean } {
  const q = useQuery(image, { id: id ?? NO_ID }, { enabled: id !== null })
  const [shown, setShown] = useState<{ id: string; src: string } | null>(null)
  if (id !== null && q.data !== undefined && shown?.id !== id) {
    const type = IMAGE_TYPE.test(q.data.type) ? q.data.type : 'image/jpeg'
    setShown({ id, src: `data:${type};base64,${q.data.data}` })
  }
  return { src: shown?.src ?? null, failed: q.isError }
}

/** A snapshot's shape until its picture has loaded: Ring's stills and live view are 16:9. */
const STILL_RATIO = 16 / 9

function CameraCard(props: {
  camera: Camera
  caption: string
  ok: boolean
  /** In the grown console: the pane's width at the picture's own aspect ratio. */
  grown: boolean
  onClick: (() => void) | undefined
}) {
  const { camera } = props
  const snap = useSnapshot(camera.snapshot?.id ?? null)
  const [ratio, setRatio] = useState(STILL_RATIO)
  // No snapshot taken yet: the caption in the corner says so, and nothing is loading (#856).
  const note =
    snap.src !== null
      ? null
      : camera.snapshot === null
        ? props.ok
          ? null
          : 'Snapshot unavailable'
        : snap.failed
          ? 'Snapshot unavailable'
          : 'Loading snapshot…'
  return (
    <div
      onClick={props.onClick}
      title={props.onClick === undefined ? undefined : 'Live view'}
      data-ring-still={props.grown ? 'grown' : 'pane'}
      style={{
        position: 'relative',
        // Grown, a portrait still stops short of the pane's height and shows whole.
        ...(props.grown ? { aspectRatio: String(ratio), maxHeight: '62vh' } : { height: 200 }),
        overflow: 'hidden',
        borderRadius: 16,
        background: 'var(--wb-track)',
        cursor: props.onClick === undefined ? 'default' : 'pointer',
      }}
    >
      {snap.src !== null && (
        <img
          src={snap.src}
          alt={`${camera.name} snapshot`}
          style={props.grown ? { ...fill, objectFit: 'contain' } : fill}
          onLoad={(e) => {
            const { naturalWidth: w, naturalHeight: h } = e.currentTarget
            if (w > 0 && h > 0) setRatio(w / h)
          }}
        />
      )}
      {note !== null && <div style={centred}>{note}</div>}
      <div
        aria-hidden
        style={{
          position: 'absolute',
          inset: 0,
          background: 'linear-gradient(to bottom, rgb(0 0 0 / 0) 50%, rgb(0 0 0 / 0.78))',
        }}
      />
      {/* The camera's name in one corner, the snapshot's time in the other. */}
      <div
        style={{
          position: 'absolute',
          left: 12,
          right: 12,
          bottom: 10,
          display: 'flex',
          alignItems: 'baseline',
          gap: 8,
          textShadow: '0 1px 3px rgb(0 0 0 / 0.5)',
        }}
      >
        <span
          style={{
            flex: 1,
            minWidth: 0,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            fontSize: 13,
            fontWeight: 700,
          }}
        >
          {camera.name}
        </span>
        <span style={{ flex: 'none', fontSize: 11, color: 'var(--wb-text-secondary)' }}>
          {props.caption}
        </span>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// Live view and clips

/** The video's black box at the widget's width, 16:9, with a bar of buttons under it. */
function Screen(props: { width: number; children: ReactNode; bar: ReactNode }) {
  return (
    <>
      <div
        style={{
          position: 'relative',
          height: videoHeight(props.width),
          overflow: 'hidden',
          borderRadius: 16,
          background: '#000',
        }}
      >
        {props.children}
      </div>
      <div style={row}>{props.bar}</div>
    </>
  )
}

type LiveState =
  | { status: 'off' }
  | { status: 'starting' | 'on'; stream: MediaStream | null }
  | { status: 'failed'; message: string }

/** One live view at a time, ended on Stop, on failure and when the widget goes away. */
function useLive(): { state: LiveState; start: (cameraId: string) => void; stop: () => void } {
  const client = useCore()
  const current = useRef<Live | null>(null)
  const [state, setState] = useState<LiveState>({ status: 'off' })
  useEffect(() => {
    // A hidden console ends live view, so no camera streams unseen; the owner presses it again.
    const end = () => {
      if (current.current === null) return
      current.current.stop()
      current.current = null
      setState({ status: 'off' })
    }
    const changed = () => {
      if (document.visibilityState === 'hidden') end()
    }
    document.addEventListener('visibilitychange', changed)
    // The shell's hotkey hides its windows without telling the page; it says so first with
    // `wb:hidden` (HIDDEN_EVENT in apps/ui/src/shell.ts, which a plugin can't import).
    window.addEventListener('wb:hidden', end)
    return () => {
      document.removeEventListener('visibilitychange', changed)
      window.removeEventListener('wb:hidden', end)
      current.current?.stop()
      current.current = null
    }
  }, [])
  const stop = () => {
    current.current?.stop()
    current.current = null
    setState({ status: 'off' })
  }
  const start = (cameraId: string) => {
    current.current?.stop()
    setState({ status: 'starting', stream: null })
    const failed = (message: string) => {
      if (current.current !== session) return
      current.current = null
      setState({ status: 'failed', message })
    }
    const session = startLive({
      cameraId,
      call: (action, input, opts) => client.call(action, input, opts),
      onTrack: (stream) => {
        if (current.current !== session) return
        setState((s) => (s.status === 'starting' || s.status === 'on' ? { ...s, stream } : s))
      },
      onFailed: failed,
    })
    current.current = session
    session.started.then(
      () => {
        if (current.current !== session) return
        setState((s) => (s.status === 'starting' ? { status: 'on', stream: s.stream } : s))
      },
      (err: unknown) => {
        // Core's own words for a refusal it explains; never a browser's error text.
        failed(failureText(err, 'It could not start. Try again in a moment.'))
      },
    )
  }
  return { state, start, stop }
}

function LiveView(props: {
  state: Exclude<LiveState, { status: 'off' }>
  name: string
  width: number
  size: ReactNode
  onStop: () => void
}) {
  const { state } = props
  const [silent, setSilent] = useState(true)
  const stream = state.status === 'failed' ? null : state.stream
  return (
    <Screen
      width={props.width}
      bar={
        state.status === 'failed' ? (
          <Button onClick={props.onStop}>Close</Button>
        ) : (
          <>
            <Button variant="primary" onClick={props.onStop}>
              ■ Stop
            </Button>
            <Button
              aria-pressed={!silent}
              onClick={() => {
                setSilent(!silent)
              }}
            >
              {silent ? '🔇 Unmute' : '🔊 Mute'}
            </Button>
            <span style={{ flex: 1 }} />
            {props.size}
          </>
        )
      }
    >
      {stream !== null && (
        <video
          ref={(el) => {
            if (el !== null && el.srcObject !== stream) el.srcObject = stream
          }}
          autoPlay
          playsInline
          muted={silent}
          aria-label={`Live view of ${props.name}`}
          style={{ ...fill, objectFit: 'contain' }}
        />
      )}
      {state.status === 'starting' && stream === null && (
        <div role="status" style={centred}>
          Starting live view…
        </div>
      )}
      {state.status === 'failed' && (
        <div role="alert" style={{ ...centred, ...toneText('warn') }}>
          {`Live view failed: ${state.message}`}
        </div>
      )}
      {state.status !== 'failed' && (
        <span
          style={{
            position: 'absolute',
            top: 10,
            left: 10,
            padding: '2px 8px',
            borderRadius: 8,
            background: 'rgb(0 0 0 / 0.55)',
            color: '#ff4d4d',
            fontSize: 11,
            fontWeight: 700,
          }}
        >
          {state.status === 'on' ? '● LIVE' : '● Connecting…'}
        </span>
      )}
    </Screen>
  )
}

/** Base64 to bytes, for a clip's Blob. */
export function fromBase64(data: string): Uint8Array<ArrayBuffer> {
  const binary = atob(data)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

function ClipView(props: {
  event: RingEvent
  timeZone: string | undefined
  width: number
  size: ReactNode
  onClose: () => void
}) {
  const { event } = props
  const client = useCore()
  const [clipState, setClipState] = useState<{ url: string } | { error: string } | null>(null)
  useEffect(() => {
    const abort = new AbortController()
    let url: string | null = null
    client.call(clip, { eventId: event.id }, { signal: abort.signal }).then(
      (out) => {
        if (abort.signal.aborted) return
        url = URL.createObjectURL(new Blob([fromBase64(out.data)], { type: out.type }))
        setClipState({ url })
      },
      (err: unknown) => {
        if (abort.signal.aborted) return
        setClipState({ error: failureText(err, 'Clip not available.') })
      },
    )
    return () => {
      abort.abort()
      if (url !== null) URL.revokeObjectURL(url)
    }
  }, [client, event.id])
  const label = eventLabel(event)
  return (
    <Screen
      width={props.width}
      bar={
        <>
          <span style={{ flex: 1, minWidth: 0, fontSize: 12, color: 'var(--wb-text-secondary)' }}>
            {`${label} · ${eventTime(event.at, props.timeZone)}`}
          </span>
          {props.size}
          <Button onClick={props.onClose}>✕ Close</Button>
        </>
      }
    >
      {clipState === null && (
        <div role="status" style={centred}>
          Loading clip…
        </div>
      )}
      {clipState !== null && 'error' in clipState && (
        <div role="alert" style={{ ...centred, ...toneText('warn') }}>
          {clipState.error}
        </div>
      )}
      {clipState !== null && 'url' in clipState && (
        <video
          src={clipState.url}
          controls
          autoPlay
          playsInline
          aria-label={`Clip: ${label}`}
          style={{ ...fill, objectFit: 'contain' }}
        />
      )}
    </Screen>
  )
}

// ---------------------------------------------------------------------------------------------
// Recent events

const link: CSSProperties = {
  padding: 0,
  border: 0,
  background: 'transparent',
  color: 'var(--wb-tone-info-to)',
  font: 'inherit',
  fontSize: 11,
  fontWeight: 600,
  cursor: 'pointer',
}

function RecentEvents(props: {
  events: readonly RingEvent[]
  /** Rows before "View all". */
  shown: number
  all: boolean
  /** The whole list scrolls in its own box (the pane), or lies open (the grown console). */
  scroll: boolean
  onAll: (all: boolean) => void
  timeZone: string | undefined
  now: Date
  playing: string | null
  onPlay: (e: RingEvent) => void
}) {
  const { events, all } = props
  const shown = events.slice(0, all ? MOST : props.shown)
  const boxed = all && props.scroll
  return (
    <>
      <div style={{ ...row, margin: '12px 4px 4px' }}>
        <h2
          style={{
            flex: 1,
            margin: 0,
            fontSize: 12,
            fontWeight: 600,
            color: 'var(--wb-text-secondary)',
          }}
        >
          Recent events
        </h2>
        {events.length > props.shown && (
          <button
            type="button"
            aria-expanded={all}
            style={link}
            onClick={() => {
              props.onAll(!all)
            }}
          >
            {all ? 'Show less' : 'View all →'}
          </button>
        )}
      </div>
      {events.length === 0 ? (
        <p style={muted}>No recent events</p>
      ) : (
        <ul
          aria-label="Recent events"
          style={{
            listStyle: 'none',
            margin: 0,
            padding: 0,
            maxHeight: boxed ? 300 : undefined,
            overflowY: boxed ? 'auto' : undefined,
            // WebView2 draws a bright white scrollbar on the dark card otherwise.
            scrollbarWidth: 'thin',
            scrollbarColor: 'var(--wb-control-border) transparent',
          }}
        >
          {shown.map((e) => (
            <li key={e.id} style={{ borderTop: '1px solid var(--wb-card-border)' }}>
              <EventRow
                event={e}
                timeZone={props.timeZone}
                now={props.now}
                playing={props.playing === e.id}
                onPlay={props.onPlay}
              />
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

const eventRow: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  width: '100%',
  boxSizing: 'border-box',
  padding: '5px 4px',
  border: 0,
  background: 'transparent',
  color: 'inherit',
  font: 'inherit',
  fontSize: 13,
  textAlign: 'left',
}

/** Glyph, label and time on the right; a ready recording plays on a click. */
function EventRow(props: {
  event: RingEvent
  timeZone: string | undefined
  now: Date
  playing: boolean
  onPlay: (e: RingEvent) => void
}) {
  const e = props.event
  const ready = e.recording === 'ready'
  const content = (
    <>
      <span
        aria-hidden
        style={{ flex: 'none', width: 20, fontFamily: "'Segoe UI Emoji', sans-serif" }}
      >
        {eventIcon(e)}
      </span>
      <span
        style={{
          flex: 1,
          minWidth: 0,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
      >
        {eventLabel(e)}
      </span>
      <span style={{ flex: 'none', fontSize: 11, color: 'var(--wb-text-muted)' }}>
        {shortTime(e.at, props.now, props.timeZone)}
      </span>
      {ready && (
        <span aria-hidden style={{ flex: 'none', fontSize: 10, color: 'var(--wb-text-muted)' }}>
          ▶
        </span>
      )}
    </>
  )
  if (!ready) return <div style={eventRow}>{content}</div>
  return (
    <button
      type="button"
      title="Play the clip"
      aria-current={props.playing ? 'true' : undefined}
      style={{ ...eventRow, cursor: 'pointer' }}
      onClick={() => {
        props.onPlay(e)
      }}
    >
      {content}
    </button>
  )
}

// ---------------------------------------------------------------------------------------------
// Signing in again

/**
 * Ring's sign-in: email and password, then the 2FA code Ring sends. The password is kept only
 * between the two steps, and cleared on any answer but "code needed".
 */
function SignInCard({ connect }: { connect: boolean }) {
  const run = useAction(signIn, { invalidates: [dashboard] })
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [step, setStep] = useState<{ attempt: string; prompt: string } | null>(null)
  const [message, setMessage] = useState<{ text: string; tone: Tone } | null>(null)
  const restart = (text: string) => {
    setPassword('')
    setCode('')
    setStep(null)
    setMessage({ text, tone: 'warn' })
  }
  const submit = () => {
    if (run.isPending) return
    setMessage(null)
    const input =
      step === null
        ? { email: email.trim(), password }
        : { email: email.trim(), password, code: code.trim(), attempt: step.attempt }
    run.mutate(input, {
      onSuccess: (out) => {
        switch (out.status) {
          case 'signed_in':
            setEmail('')
            setPassword('')
            setCode('')
            setStep(null)
            // Plain, not green: colour is for what is wrong or waits.
            setMessage({ text: 'Signed in to Ring.', tone: 'neutral' })
            break
          case 'code_needed':
            setCode('')
            setStep({ attempt: out.attempt, prompt: out.prompt })
            break
          case 'failed':
            restart(out.message)
            break
        }
      },
      onError: (err) => {
        restart(err.message)
      },
    })
  }
  const ready =
    step === null ? email.trim().length >= 3 && password !== '' : code.trim().length >= 4
  return (
    <Card
      title={connect ? 'Connect Ring' : 'Ring needs you to sign in again'}
      accent={connect ? 'neutral' : 'warn'}
    >
      <form
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        {step === null && (
          <p style={{ ...muted, margin: '0 0 8px' }}>
            Your email and password go to Ring only and are not kept.
          </p>
        )}
        {step === null ? (
          <>
            <label style={{ ...muted, display: 'block', margin: '0 0 6px' }}>
              Email
              <input
                type="email"
                autoComplete="off"
                value={email}
                maxLength={200}
                onChange={(e) => {
                  setEmail(e.currentTarget.value)
                }}
                style={field}
              />
            </label>
            <label style={{ ...muted, display: 'block', margin: 0 }}>
              Password
              <input
                type="password"
                autoComplete="off"
                value={password}
                maxLength={200}
                onChange={(e) => {
                  setPassword(e.currentTarget.value)
                }}
                style={field}
              />
            </label>
          </>
        ) : (
          <>
            <p style={{ margin: '0 0 6px', fontSize: 12 }}>{step.prompt}</p>
            <label style={{ ...muted, display: 'block', margin: 0 }}>
              Code
              <input
                inputMode="numeric"
                autoComplete="off"
                value={code}
                maxLength={12}
                onChange={(e) => {
                  setCode(e.currentTarget.value)
                }}
                style={field}
              />
            </label>
          </>
        )}
        <div style={row}>
          <Button type="submit" variant="primary" disabled={!ready || run.isPending}>
            {run.isPending ? 'Signing in…' : step === null ? 'Continue' : 'Verify'}
          </Button>
          {step !== null && (
            <Button
              disabled={run.isPending}
              onClick={() => {
                setPassword('')
                setCode('')
                setStep(null)
              }}
            >
              Start over
            </Button>
          )}
        </div>
        {message !== null && (
          <p role="status" style={{ ...muted, ...toneText(message.tone) }}>
            {message.text}
          </p>
        )}
      </form>
    </Card>
  )
}
