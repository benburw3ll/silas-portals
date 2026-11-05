// WHOOP's widget, laid out as v0.1's: a status line, the recovery, strain and sleep dials, a line
// of HRV, resting heart rate, SpO2 and skin temperature, and the last 7 days (recovery bars by
// zone, with the strain line). Without a WHOOP sign-in it shows Connect instead. In shadow mode
// the data is v0.1's and signing in is v0.1's job, so Connect and Refresh are off.
import { useAction, useConnection, useQuery } from '@widgetbutler/sdk/react'
import {
  Button,
  Card,
  ComboChart,
  Dial,
  formatAge,
  StaleBadge,
  WidgetFrame,
  type Tone,
} from '@widgetbutler/ui'
import { useEffect, useState, type CSSProperties } from 'react'
import type { z } from 'zod'
import { connect, dashboard, refresh, updated, type Dashboard } from '../contract.ts'

type View = z.output<typeof Dashboard>
type Snap = NonNullable<View['snapshot']>
type Good = Extract<Snap, { status: 'ok' }>

/** v0.1's recovery zones: green from 67, yellow from 34, red below. */
export function recoveryTone(score: number | null): Tone {
  if (score === null) return 'neutral'
  if (score >= 67) return 'good'
  if (score >= 34) return 'warn'
  return 'bad'
}
const zoneWord = (score: number | null) =>
  score === null ? 'no data' : score >= 67 ? 'green' : score >= 34 ? 'yellow' : 'red'

const n = (v: number | null, digits: number) => (v === null ? '--' : v.toFixed(digits))

/** 7.12 h as "7:07 h", as v0.1 shows hours slept. */
export function hoursText(hours: number | null): string {
  if (hours === null) return ''
  let h = Math.floor(hours)
  let m = Math.round((hours - h) * 60)
  if (m === 60) {
    h += 1
    m = 0
  }
  return `${String(h)}:${String(m).padStart(2, '0')} h`
}

/** The data to draw: the snapshot, or the last good one while WHOOP can't be reached. */
const shown = (s: Snap | null): Good | null =>
  s === null ? null : s.status === 'ok' ? s : 'last_good' in s ? (s.last_good ?? null) : null

const statusLine = (view: View, now: number): { text: string; tone: Tone } => {
  const s = view.snapshot
  if (s === null) {
    return {
      text: view.mode === 'shadow' ? "Waiting for v0.1's data" : 'Loading…',
      tone: 'neutral',
    }
  }
  if (s.status === 'reauth_needed') return { text: '● Login expired: reconnect', tone: 'warn' }
  if (!view.connected || s.status === 'not_connected') {
    return { text: '● Connect WHOOP to see your data', tone: 'warn' }
  }
  if (s.status === 'ok') {
    const age = formatAge(now - Date.parse(s.updated_at))
    return { text: `✓ Updated ${age === 'just now' ? age : `${age} ago`}`, tone: 'good' }
  }
  const good = shown(s)
  if (good === null) return { text: "● Can't reach WHOOP: retrying", tone: 'neutral' }
  return {
    text: `● Offline: last data ${formatAge(now - Date.parse(good.updated_at))} ago`,
    tone: 'warn',
  }
}

const row: CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)' }
const info: CSSProperties = {
  margin: '6px 2px 0',
  fontFamily: 'var(--wb-font-number)',
  fontSize: 10,
  color: 'var(--wb-text-secondary)',
}
const note: CSSProperties = { margin: '6px 2px 0', fontSize: 11, color: 'var(--wb-text-muted)' }

/** The time, ticking every 30 seconds, for "Updated N min ago". */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now())
    }, 30_000)
    return () => {
      clearInterval(timer)
    }
  }, [])
  return now
}

export default function Widget() {
  const query = useQuery(dashboard, {}, { refreshOn: [updated] })
  const offline = useConnection() === 'offline'
  const view = query.data
  const now = useNow()
  const status = view === undefined ? null : statusLine(view, now)
  const data = view === undefined ? null : shown(view.snapshot)
  const signIn =
    view !== undefined &&
    (view.snapshot === null
      ? view.mode === 'write'
      : !view.connected || view.snapshot.status === 'not_connected')
  return (
    <WidgetFrame
      family="panel"
      title="WHOOP"
      width={300}
      subtitle={
        status === null ? (
          'Loading…'
        ) : (
          <span style={{ color: `var(--wb-tone-${status.tone}-to)` }}>{status.text}</span>
        )
      }
      actions={
        <StaleBadge
          updatedAt={data === null ? null : new Date(data.updated_at)}
          staleAfterMs={45 * 60_000}
          offline={offline}
        />
      }
    >
      {query.error !== null && <p role="alert">{query.error.message}</p>}
      {view !== undefined && signIn && <ConnectCard mode={view.mode} />}
      {data !== null && !signIn && <Body data={data} />}
      {view !== undefined && !signIn && <Footer view={view} />}
    </WidgetFrame>
  )
}

function Body({ data }: { data: Good }) {
  const r = data.recovery.score
  const strain = data.strain.day_strain
  const sleep = data.sleep.performance_pct
  const { recovery: rec } = data
  return (
    <>
      <Card>
        <div style={row}>
          <Dial
            label="Recovery"
            fraction={r === null ? null : r / 100}
            display={r === null ? '--' : `${r.toFixed(0)}%`}
            tone={recoveryTone(r)}
            sub={zoneWord(r)}
          />
          <Dial
            label="Strain"
            fraction={strain === null ? null : strain / 21}
            display={n(strain, 1)}
            tone="info"
            sub="of 21"
          />
          <Dial
            label="Sleep"
            fraction={sleep === null ? null : sleep / 100}
            display={sleep === null ? '--' : `${sleep.toFixed(0)}%`}
            tone="info"
            sub={hoursText(data.sleep.hours_slept)}
          />
        </div>
      </Card>
      <p style={info}>
        {`HRV ${n(rec.hrv_ms, 0)} ms · RHR ${n(rec.resting_hr, 0)} bpm · SpO2 ${n(rec.spo2, 0)}% · Skin ${n(rec.skin_temp_c, 1)}°C`}
      </p>
      <Card title="Last 7 days">
        <ComboChart
          days={data.history.map((d) => ({
            label: d.weekday,
            bar: d.recovery,
            tone: recoveryTone(d.recovery),
            line: d.strain,
            title: `${d.weekday} ${d.date}: recovery ${n(d.recovery, 0)}%, strain ${n(d.strain, 1)}`,
          }))}
          slots={7}
          label="Recovery and strain over the last 7 days"
          emptyText="No history yet"
          barMax={100}
          barTicks={[0, 50, 100]}
          lineMax={21}
          lineTicks={[0, 7, 14, 21]}
        />
      </Card>
    </>
  )
}

function ConnectCard({ mode }: { mode: View['mode'] }) {
  const signIn = useAction(connect, { invalidates: [dashboard] })
  const [message, setMessage] = useState<string | null>(null)
  if (mode === 'shadow') {
    return (
      <Card>
        <p>Not connected to WHOOP.</p>
        <p style={note}>v0.1 signs in to WHOOP until this widget is cut over.</p>
      </Card>
    )
  }
  return (
    <Card>
      <p>Not connected to WHOOP yet.</p>
      <Button
        variant="primary"
        disabled={signIn.isPending}
        onClick={() => {
          setMessage(null)
          signIn.mutate(
            {},
            {
              onSuccess: (out) => {
                setMessage(out.message)
              },
              onError: (err) => {
                setMessage(err.message)
              },
            },
          )
        }}
      >
        {signIn.isPending ? 'Waiting for WHOOP…' : 'Connect WHOOP'}
      </Button>
      <p style={note} role="status">
        {signIn.isPending
          ? 'Sign in to WHOOP in the browser window that just opened, and click Allow.'
          : message}
      </p>
    </Card>
  )
}

function Footer({ view }: { view: View }) {
  const now = useAction(refresh, { invalidates: [dashboard] })
  if (view.mode === 'shadow') {
    return <p style={note}>Showing v0.1's data until the cutover.</p>
  }
  return (
    <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 6 }}>
      <Button
        disabled={now.isPending}
        onClick={() => {
          now.mutate({})
        }}
      >
        {now.isPending ? 'Refreshing…' : 'Refresh now'}
      </Button>
    </div>
  )
}
