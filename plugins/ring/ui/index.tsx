// Ring's widget, laid out as v0.1's (its ring-widget.ps1): a header with Go live, the
// first camera's latest snapshot with its name, time and battery, and the recent activity, whose
// clips play on a click. Live view (WebRTC, ./live.ts) and clips play inside the widget, in the
// snapshot's place, and the widget widens while one plays (the shell fits its window to it). The
// menu (⋯, or a right-click) has Refresh, which wakes the camera for a new snapshot. When Ring
// refuses the token, a sign-in card takes Ring's email, password and 2FA code.
import { CoreError } from '@silas/sdk/client'
import { useAction, useConnection, useCore, useOwner, useQuery } from '@silas/sdk/react'
import {
  Button,
  Card,
  COMPACT_STATE_TEXT,
  COMPACT_STATE_TONE,
  StaleBadge,
  WidgetFrame,
  type CompactLine,
  type Tone,
} from '@silas/ui'
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from 'react'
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
import { startLive, type Live } from './live.ts'

type Camera = Dashboard['cameras'][number]

/** v0.1's width. */
const WIDTH = 340
/** The width while live view or a clip plays, if the owner keeps it large. */
const WIDE = 640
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

/** Intl puts a narrow no-break space before AM/PM in some versions; v0.1 has a plain one. */
const plain = (s: string) => s.replaceAll(' ', ' ')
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

/** v0.1's caption: "Snapshot 3:05 PM · 🔋 87%", with the date when the snapshot isn't today's. */
export function snapshotCaption(camera: Camera, now: Date, timeZone?: string): string {
  const parts: string[] = []
  if (camera.snapshot !== null) {
    const at = camera.snapshot.takenAt
    const today = dayOf(new Date(at), timeZone) === dayOf(now, timeZone)
    parts.push(`Snapshot ${today ? clockTime(at, timeZone) : eventTime(at, timeZone)}`)
  }
  if (camera.battery !== null) parts.push(`🔋 ${Math.round(camera.battery)}%`)
  return parts.join(' · ')
}

const isPerson = (detection: string) => detection === 'human' || detection === 'person'

/** v0.1's event label: "Doorbell ring", "Live view", "Person detected", "Motion · vehicle"... */
export function eventLabel(e: Pick<RingEvent, 'kind' | 'detection'>): string {
  if (e.kind === 'ding') return 'Doorbell ring'
  if (e.kind === 'on_demand') return 'Live view'
  const d = e.detection ?? ''
  if (isPerson(d)) return 'Person detected'
  return d === '' ? 'Motion' : `Motion · ${d}`
}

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

/** The header's status line, as v0.1's: "Updated 3:05 PM", "Connecting…" or what's wrong. */
function statusLine(data: Dashboard | undefined, timeZone?: string): { text: string; tone: Tone } {
  if (data === undefined) return { text: 'Connecting…', tone: 'neutral' }
  switch (data.connection.status) {
    case 'ok':
      return data.updatedAt === null
        ? { text: 'Connecting…', tone: 'neutral' }
        : { text: `Updated ${clockTime(data.updatedAt, timeZone)}`, tone: 'neutral' }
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

/** The time now, again every 30 seconds, for "today" and the stale badge. */
function useNow(): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(new Date())
    }, 30_000)
    return () => {
      clearInterval(timer)
    }
  }, [])
  return now
}

// ---------------------------------------------------------------------------------------------
// The widget

export default function Widget() {
  // The server fetches a snapshot only when one is due, so polling the dashboard is cheap.
  const query = useQuery(dashboard, {}, { refreshOn: [updated], refetchIntervalMs: 30_000 })
  const offline = useConnection() === 'offline'
  const timeZone = useOwner()?.timeZone
  const now = useNow()
  const live = useLive()
  const refresh = useAction(takeSnapshot, { invalidates: [dashboard] })
  const [clipOf, setClipOf] = useState<RingEvent | null>(null)
  const [large, setLarge] = useState(true)
  const [menu, setMenu] = useState(false)

  const data = query.data
  const camera = data?.cameras[0]
  const status = data?.connection.status
  const liveOn = live.state.status === 'starting' || live.state.status === 'on'
  const canLive = data !== undefined && camera !== undefined && status === 'ok' && !liveOn
  const playing = live.state.status !== 'off' || clipOf !== null
  const width = playing && large ? WIDE : WIDTH
  const line = statusLine(data, timeZone)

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
    // A right-click opens the menu, as v0.1's did (instead of the browser's own).
    <div
      style={{ display: 'contents' }}
      onContextMenu={(e: MouseEvent) => {
        e.preventDefault()
        setMenu(true)
      }}
    >
      <WidgetFrame
        family="glass"
        title="Ring"
        width={width}
        compact={compactLine(data, query.error !== null, offline, timeZone)}
        subtitle={<span style={toneText(line.tone)}>{line.text}</span>}
        actions={
          <>
            <StaleBadge
              updatedAt={data?.updatedAt == null ? null : new Date(data.updatedAt)}
              staleAfterMs={5 * 60_000}
              offline={offline}
              now={now}
            />
            <Button disabled={!canLive} onClick={goLive}>
              <span
                aria-hidden
                style={{ width: 8, height: 8, borderRadius: 4, background: '#ff4d4d' }}
              />
              Go live
            </Button>
            <Menu
              open={menu}
              onOpen={setMenu}
              items={[
                {
                  label: 'Refresh',
                  disabled: camera === undefined || refresh.isPending,
                  run: () => {
                    if (camera !== undefined) refresh.mutate({ cameraId: camera.id })
                  },
                },
              ]}
            />
          </>
        }
      >
        {query.error !== null && (
          <p role="alert" style={{ ...muted, ...toneText('warn') }}>
            {query.error.message}
          </p>
        )}
        {data !== undefined && <ConnectionNote data={data} />}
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
        ) : camera !== undefined ? (
          <CameraCard
            camera={camera}
            caption={snapshotCaption(camera, now, timeZone)}
            ok={status === 'ok'}
            onClick={canLive ? goLive : undefined}
          />
        ) : (
          data !== undefined &&
          status === 'ok' && <p style={muted}>No Ring cameras on this account.</p>
        )}
        {refresh.isPending && (
          <p role="status" style={muted}>
            Waking the camera for a new snapshot…
          </p>
        )}
        {refresh.error !== null && (
          <p role="alert" style={{ ...muted, ...toneText('warn') }}>
            {failureText(refresh.error, 'The camera could not take a snapshot.')}
          </p>
        )}
        {data !== undefined && (
          <Activity
            events={data.events}
            timeZone={timeZone}
            playing={clipOf?.id ?? null}
            onPlay={play}
          />
        )}
      </WidgetFrame>
    </div>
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
// The menu

interface MenuItem {
  label: string
  disabled?: boolean
  run: () => void
}

/** The ⋯ button and its menu, which a right-click on the widget opens too. */
function Menu(props: { open: boolean; onOpen: (open: boolean) => void; items: MenuItem[] }) {
  const { open, onOpen } = props
  // Mouse downs in here must not reach the header, which would start dragging the window.
  const keep = (e: MouseEvent) => {
    e.stopPropagation()
  }
  return (
    <span style={{ position: 'relative', display: 'inline-flex' }}>
      <Button
        aria-label="Menu"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          onOpen(!open)
        }}
      >
        ⋯
      </Button>
      {open && (
        <>
          <div
            aria-hidden
            style={{ position: 'fixed', inset: 0, zIndex: 2 }}
            onMouseDown={(e) => {
              keep(e)
              onOpen(false)
            }}
            onContextMenu={(e) => {
              e.preventDefault()
              e.stopPropagation()
              onOpen(false)
            }}
          />
          <div
            role="menu"
            aria-label="Ring"
            onMouseDown={keep}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onOpen(false)
            }}
            style={{
              position: 'absolute',
              top: '100%',
              right: 0,
              zIndex: 3,
              minWidth: 150,
              marginTop: 4,
              padding: 4,
              borderRadius: 12,
              border: '1px solid var(--wb-window-border)',
              background: 'rgb(30 30 36 / 0.97)',
              boxShadow: 'var(--wb-window-shadow)',
            }}
          >
            {props.items.map((item, i) => (
              <button
                key={item.label}
                type="button"
                role="menuitem"
                disabled={item.disabled}
                autoFocus={i === 0}
                onClick={() => {
                  onOpen(false)
                  item.run()
                }}
                style={{
                  display: 'block',
                  width: '100%',
                  padding: '6px 10px',
                  border: 0,
                  borderRadius: 8,
                  background: 'transparent',
                  color: 'var(--wb-text)',
                  font: 'inherit',
                  fontSize: 13,
                  textAlign: 'left',
                  cursor: item.disabled === true ? 'default' : 'pointer',
                  opacity: item.disabled === true ? 0.4 : 1,
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
        </>
      )}
    </span>
  )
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

function CameraCard(props: {
  camera: Camera
  caption: string
  ok: boolean
  onClick: (() => void) | undefined
}) {
  const { camera } = props
  const snap = useSnapshot(camera.snapshot?.id ?? null)
  const note =
    snap.src !== null
      ? null
      : (camera.snapshot === null && !props.ok) || snap.failed
        ? 'Snapshot unavailable'
        : 'Loading snapshot…'
  return (
    <div
      onClick={props.onClick}
      title={props.onClick === undefined ? undefined : 'Go live'}
      style={{
        position: 'relative',
        height: 200,
        overflow: 'hidden',
        borderRadius: 16,
        background: '#2a2a30',
        cursor: props.onClick === undefined ? 'default' : 'pointer',
      }}
    >
      {snap.src !== null && <img src={snap.src} alt={`${camera.name} snapshot`} style={fill} />}
      {note !== null && <div style={centred}>{note}</div>}
      <div
        aria-hidden
        style={{
          position: 'absolute',
          inset: 0,
          background: 'linear-gradient(to bottom, rgb(0 0 0 / 0) 50%, rgb(0 0 0 / 0.78))',
        }}
      />
      <div style={{ position: 'absolute', left: 14, right: 14, bottom: 12 }}>
        <div style={{ fontSize: 16, fontWeight: 700, textShadow: '0 1px 3px rgb(0 0 0 / 0.5)' }}>
          {camera.name}
        </div>
        <div style={{ fontSize: 11, color: 'rgb(255 255 255 / 0.87)' }}>{props.caption}</div>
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
  useEffect(
    () => () => {
      current.current?.stop()
      current.current = null
    },
    [],
  )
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
        failed(err instanceof Error ? err.message : String(err))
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
// Recent activity

const tile: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  width: '100%',
  boxSizing: 'border-box',
  padding: '8px 12px',
  textAlign: 'left',
}

function Activity(props: {
  events: readonly RingEvent[]
  timeZone: string | undefined
  playing: string | null
  onPlay: (e: RingEvent) => void
}) {
  return (
    <>
      <h2
        style={{
          margin: '14px 0 6px 4px',
          fontSize: 10,
          fontWeight: 600,
          letterSpacing: 0.4,
          textTransform: 'uppercase',
          color: 'rgb(255 255 255 / 0.67)',
        }}
      >
        Recent activity
      </h2>
      {props.events.length === 0 ? (
        <p style={muted}>No recent activity</p>
      ) : (
        <ul
          aria-label="Recent activity"
          style={{
            listStyle: 'none',
            margin: 0,
            padding: 0,
            maxHeight: 300,
            overflowY: 'auto',
            // WebView2 draws a bright white scrollbar on the dark card otherwise.
            scrollbarWidth: 'thin',
            scrollbarColor: 'rgba(255, 255, 255, 0.25) transparent',
          }}
        >
          {props.events.slice(0, 15).map((e) => (
            <li key={e.id} style={{ marginBottom: 6 }}>
              <EventRow
                event={e}
                timeZone={props.timeZone}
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

function EventRow(props: {
  event: RingEvent
  timeZone: string | undefined
  playing: boolean
  onPlay: (e: RingEvent) => void
}) {
  const e = props.event
  const ready = e.recording === 'ready'
  const content = (
    <>
      <span
        aria-hidden
        style={{
          display: 'inline-flex',
          flex: 'none',
          alignItems: 'center',
          justifyContent: 'center',
          width: 30,
          height: 30,
          borderRadius: 15,
          background: e.kind === 'ding' ? 'rgb(57 160 255 / 0.33)' : 'rgb(255 255 255 / 0.21)',
          fontFamily: "'Segoe UI Emoji', sans-serif",
          fontSize: 14,
        }}
      >
        {eventIcon(e)}
      </span>
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: 'block', fontSize: 13, fontWeight: 600 }}>{eventLabel(e)}</span>
        <span
          style={{ display: 'block', fontSize: 11, fontWeight: 400, color: 'var(--wb-text-muted)' }}
        >
          {eventTime(e.at, props.timeZone)}
        </span>
      </span>
      {ready && (
        <span aria-hidden style={{ fontSize: 11, color: 'rgb(255 255 255 / 0.67)' }}>
          ▶
        </span>
      )}
    </>
  )
  if (!ready) {
    return (
      <div
        style={{
          ...tile,
          border: '1px solid var(--wb-control-border)',
          borderRadius: 'var(--wb-control-radius)',
          background: 'var(--wb-control-bg)',
        }}
      >
        {content}
      </div>
    )
  }
  return (
    <Button
      title="Play the clip"
      aria-current={props.playing ? 'true' : undefined}
      style={{ ...tile, justifyContent: 'flex-start' }}
      onClick={() => {
        props.onPlay(e)
      }}
    >
      {content}
    </Button>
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
            setMessage({ text: 'Signed in to Ring.', tone: 'good' })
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
