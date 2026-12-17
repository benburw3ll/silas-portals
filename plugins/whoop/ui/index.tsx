// WHOOP's widget in the glass family (#360, docs/design/v1-screens.md section 2): the status line,
// the recovery, strain and sleep dials with one sub each, the average time the owner falls asleep
// over the last 7 nights and how it compares with the week before, the recovery bars of the last 7
// days, the bedtime's trend over up to 12 weeks (BedtimeTrend.tsx), and "More": resting heart rate,
// SpO2, skin temperature and Refresh now. The compact line is the recovery, with strain and sleep
// named (#1442). Without a WHOOP sign-in it shows Connect. The dials are one row of three equal
// columns, each dial centred in its own, and the charts are drawn at their measured width, so both
// share their left and right edges at any width (#1302). Wherever the body has the room (ROOMY: the
// console's pane, a kept body at full size) it shows everything at once: the two charts stand
// taller, side by side, and "More" lies open as a grid of small stat tiles. Only a narrow body (the
// widget's own column, a kept body on a small screen) stacks them and folds "More" into one line. The
// whole view fits the pane, so the manifest asks for no more (`sizes.wide` is the pane's own 656
// by 632) and the console offers no Expand for it (apps/ui/src/widget/focus.ts, `expands`).
import { useAction, useConnection, useOwner, useQuery } from '@silas/sdk/react'
import {
  Button,
  Card,
  COMPACT_STATE_TEXT,
  COMPACT_STATE_TONE,
  Dial,
  formatAge,
  StaleBadge,
  Stat,
  WidgetFrame,
  type CompactLine,
  type Tone,
} from '@silas/ui'
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { z } from 'zod'
import { connect, dashboard, refresh, updated, type Dashboard } from '../contract.ts'
import { earlierBy, isEarlier, sinceTheWeekBefore } from '../bedtimes.ts'
import { bedtimeText, recoveryTone } from '../scores.ts'
import { BedtimeTrend, trendOf } from './BedtimeTrend.tsx'

type View = z.output<typeof Dashboard>
type Snap = NonNullable<View['snapshot']>
type Good = Extract<Snap, { status: 'ok' }>

/** The widget's content width: the column's, as most widgets. */
export const WIDTH = 340

/**
 * The least content width that shows the whole body: three stat tiles a row under the taller
 * bars. The pane's 615 (655 less its 20 px sides) and a kept body at full size (546) have it; the
 * widget's own 340 and a kept body on a small screen fold "More" into one line.
 */
export const ROOMY = 480

/** v0.1's recovery zones (scores.ts, which the console tile's rings share). */
export { recoveryTone }

const n = (v: number | null, digits: number) => (v === null ? '--' : v.toFixed(digits))
const pct = (v: number | null) => (v === null ? '--' : `${v.toFixed(0)}%`)

/** Skin temperature in the owner's unit (their profile's): WHOOP gives it in °C. */
const skinTemp = (c: number | null, fahrenheit: boolean): { value: string; unit: string } =>
  fahrenheit
    ? { value: n(c === null ? null : (c * 9) / 5 + 32, 1), unit: '°F' }
    : { value: n(c, 1), unit: '°C' }

/** 7.7 h as "7h 42m", as the design shows hours slept. */
export function hoursText(hours: number | null): string {
  if (hours === null) return '--'
  let h = Math.floor(hours)
  let m = Math.round((hours - h) * 60)
  if (m === 60) {
    h += 1
    m = 0
  }
  return `${String(h)}h ${String(m).padStart(2, '0')}m`
}

/** The data to draw: the snapshot, or the last good one while WHOOP can't be reached. */
const shown = (s: Snap | null): Good | null =>
  s === null ? null : s.status === 'ok' ? s : 'last_good' in s ? (s.last_good ?? null) : null

const needsSignIn = (view: View) =>
  view.snapshot === null || !view.connected || view.snapshot.status === 'not_connected'

/** "7:05 AM" in the owner's time zone, with the weekday when it wasn't today. */
function syncedText(at: string, now: number, timeZone: string | undefined): string {
  try {
    return syncedIn(at, now, timeZone === undefined ? {} : { timeZone })
  } catch {
    // A time zone the browser doesn't know: the machine's own, rather than no widget.
    return syncedIn(at, now, {})
  }
}

function syncedIn(at: string, now: number, zone: { timeZone?: string }): string {
  const t = new Date(at)
  const time = t.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', ...zone })
  const day = (d: Date) => d.toLocaleDateString('en-CA', zone)
  if (day(t) === day(new Date(now))) return `Synced at ${time}`
  return `Synced ${t.toLocaleDateString('en-US', { weekday: 'short', ...zone })} at ${time}`
}

const statusLine = (
  view: View,
  now: number,
  timeZone: string | undefined,
): { text: string; tone: Tone | null } => {
  const s = view.snapshot
  if (s?.status === 'reauth_needed') return { text: '● Login expired: reconnect', tone: 'warn' }
  // The card under it says how to connect: the line only says the state (#1496).
  if (!view.connected || s?.status === 'not_connected') return { text: 'Not connected', tone: null }
  if (s === null) return { text: 'Loading…', tone: null }
  if (s.status === 'ok') return { text: syncedText(s.updated_at, now, timeZone), tone: null }
  const good = shown(s)
  if (good === null) return { text: "● Can't reach WHOOP: retrying", tone: 'neutral' }
  // formatAge says "just now" under a minute, which takes no "ago".
  const age = formatAge(now - Date.parse(good.updated_at))
  return {
    text: `● Offline: last data ${age === 'just now' ? age : `${age} ago`}`,
    tone: 'warn',
  }
}

/**
 * The one line (#295): the recovery, then strain and sleep, each named as Meal's facts line names
 * them ("Strain 11.4 · Sleep 7h 10m", #1442, the hours as `hoursText` writes them), or the state
 * when there is none.
 */
export function compactLine(view: View | undefined, offline: boolean): CompactLine {
  const state = (key: keyof typeof COMPACT_STATE_TEXT): CompactLine => ({
    value: '--',
    state: COMPACT_STATE_TEXT[key],
    tone: COMPACT_STATE_TONE[key],
  })
  if (offline) return state('offline')
  if (view === undefined) return state('empty')
  if (needsSignIn(view) || view.snapshot?.status === 'reauth_needed') return state('needsSetup')
  const data = shown(view.snapshot)
  if (data === null) return state('failing')
  const r = data.recovery.score
  return {
    value: pct(r),
    state: `Strain ${n(data.strain.day_strain, 1)} · Sleep ${hoursText(data.sleep.hours_slept)}`,
    tone: recoveryTone(r),
  }
}

/** Three equal columns that never wrap, each dial centred over its label and sub line. */
const row: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
  justifyItems: 'center',
}
/** The open "More"'s stat tiles: as many columns as the room holds. */
const tiles: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fill, minmax(132px, 1fr))',
  gap: 8,
}
const heading: CSSProperties = {
  margin: '10px 2px 4px',
  fontSize: 11,
  fontWeight: 700,
  color: 'var(--wb-text-secondary)',
}
/** The two charts: side by side where the body has the room, one over the other in a narrow one. */
const pair: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
  gap: 20,
}
/** A chart's heading with its key at the other end. */
const headed: CSSProperties = {
  display: 'flex',
  alignItems: 'baseline',
  justifyContent: 'space-between',
  gap: 8,
}
const key: CSSProperties = { fontSize: 10, fontWeight: 400, color: 'var(--wb-text-muted)' }
/** The average bedtime: one centred line under the dials, its time in the number face. */
const bedtime: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'baseline',
  justifyContent: 'center',
  gap: '0 8px',
  margin: '8px 2px 0',
}
const bedtimeLabel: CSSProperties = { fontSize: 11, color: 'var(--wb-text-secondary)' }
const bedtimeValue: CSSProperties = {
  fontFamily: 'var(--wb-font-number)',
  fontSize: 16,
  fontWeight: 700,
  fontVariantNumeric: 'tabular-nums',
  color: 'var(--wb-text)',
}
const info: CSSProperties = {
  margin: '6px 2px 0',
  fontFamily: 'var(--wb-font-number)',
  fontSize: 10,
  color: 'var(--wb-text-secondary)',
}
const note: CSSProperties = { margin: '6px 2px 0', fontSize: 11, color: 'var(--wb-text-muted)' }
/** A plain line in the body's small secondary text: the connect card's words (#1496). */
const plain: CSSProperties = { margin: 0, fontSize: 12, color: 'var(--wb-text-secondary)' }
/** A failure in Money's style (plugins/money/ui): one red line. */
const failed: CSSProperties = { margin: 0, fontSize: 13, color: 'var(--wb-tone-bad)' }

/** The time, ticking every 30 seconds, for the status line. */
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
  const owner = useOwner()
  const fahrenheit = owner?.units.temperature === 'f'
  const view = query.data
  const now = useNow()
  // The body's own width, not where it is: the pane, a kept body and the grown console alike.
  const [width, measure] = useWidth()
  const roomy = width >= ROOMY
  const status = view === undefined ? null : statusLine(view, now, owner?.timeZone)
  const data = view === undefined ? null : shown(view.snapshot)
  const signIn = view !== undefined && needsSignIn(view)
  return (
    <WidgetFrame
      family="glass"
      title="WHOOP"
      width={WIDTH}
      compact={compactLine(view, offline)}
      subtitle={
        // Loading… only while the first read is on its way: a failed one says so in the body.
        status === null ? (
          query.error === null ? (
            'Loading…'
          ) : undefined
        ) : status.tone === null ? (
          status.text
        ) : (
          <span style={{ color: `var(--wb-tone-${status.tone}-to)` }}>{status.text}</span>
        )
      }
      actions={
        // While sign-in is needed the subtitle already says so: no "No data yet" badge too (#841).
        signIn && !offline ? null : (
          <StaleBadge
            updatedAt={data === null ? null : new Date(data.updated_at)}
            staleAfterMs={45 * 60_000}
            offline={offline}
          />
        )
      }
    >
      <div ref={measure}>
        {query.error !== null && (
          <p role="alert" style={failed}>
            {query.error.message}
          </p>
        )}
        {signIn && <ConnectCard />}
        {data !== null && !signIn && <Body data={data} nights={view?.nights ?? []} tall={roomy} />}
        {view !== undefined &&
          !signIn &&
          (roomy ? (
            <Numbers data={data} fahrenheit={fahrenheit} />
          ) : (
            <More data={data} fahrenheit={fahrenheit} />
          ))}
      </div>
    </WidgetFrame>
  )
}

function Body({ data, nights, tall }: { data: Good; nights: View['nights']; tall: boolean }) {
  const trend = trendOf(nights)
  const height = tall ? BARS_H_TALL : BARS_H
  const r = data.recovery.score
  const strain = data.strain.day_strain
  const sleep = data.sleep.performance_pct
  return (
    <>
      <div role="group" aria-label="Today" style={row}>
        <Dial
          label="Recovery"
          fraction={r === null ? null : r / 100}
          display={pct(r)}
          tone={recoveryTone(r)}
          sub={`HRV ${n(data.recovery.hrv_ms, 0)} ms`}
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
          display={pct(sleep)}
          tone="info"
          sub={hoursText(data.sleep.hours_slept)}
        />
      </div>
      <AverageBedtime data={data} nights={nights} />
      <div style={tall && trend !== null ? pair : undefined}>
        <div>
          <p style={heading}>Recovery, last 7 days</p>
          <WidthBox>
            {(width) => <RecoveryBars days={data.history} width={width} height={height} />}
          </WidthBox>
        </div>
        {trend !== null && (
          <div>
            <p style={{ ...heading, ...headed }}>
              Bedtime, last {trend.weeks} weeks
              <span style={key}>
                <span aria-hidden="true">• </span>a night
                <span aria-hidden="true" style={{ color: 'var(--wb-tone-info)' }}>
                  {'  ━ '}
                </span>
                7-night average
              </span>
            </p>
            <WidthBox>
              {(width) => <BedtimeTrend trend={trend} width={width} height={height} />}
            </WidthBox>
          </div>
        )}
      </div>
    </>
  )
}

/**
 * The time the owner falls asleep, averaged over the last 7 nights, on one line under the dials;
 * nothing without a night to average. It says how many nights when WHOOP is missing some, and how
 * the average moved from the week before: in the good tone when it is earlier, in plain text when
 * it isn't, since a late week is a fact and not an alarm.
 */
function AverageBedtime({ data, nights }: { data: Good; nights: View['nights'] }) {
  const at = bedtimeText(data)
  const count = data.bedtime?.nights ?? 0
  const earlier = earlierBy(nights)
  if (at === null) return null
  return (
    <p style={bedtime} role="group" aria-label="Average bedtime">
      <span style={bedtimeLabel}>Average bedtime</span>
      <span style={bedtimeValue}>{at}</span>
      <span style={bedtimeLabel}>
        {count === 1 ? 'last night only' : `last ${String(count)} nights`}
      </span>
      {earlier !== null && (
        <span
          style={
            isEarlier(earlier)
              ? { ...bedtimeLabel, fontWeight: 700, color: 'var(--wb-tone-good-to)' }
              : bedtimeLabel
          }
        >
          {sinceTheWeekBefore(earlier)}
        </span>
      )}
    </p>
  )
}

/**
 * A box's width in whole px, and the ref that watches it: WIDTH until it is measured (a test
 * without layout). The first reading is taken as the box mounts, so a roomy body is drawn open
 * from its first paint.
 */
function useWidth(): [number, (el: HTMLDivElement | null) => void] {
  const [width, setWidth] = useState(WIDTH)
  const observer = useRef<ResizeObserver | null>(null)
  // One function for the box's life, so the observer isn't made again on every render.
  const watch = useCallback((el: HTMLDivElement | null) => {
    observer.current?.disconnect()
    observer.current = null
    if (el === null || typeof ResizeObserver === 'undefined') return
    const fit = (w: number) => {
      if (w > 0) setWidth(Math.floor(w))
    }
    fit(el.getBoundingClientRect().width)
    const o = new ResizeObserver(([entry]) => {
      fit(entry?.contentRect.width ?? 0)
    })
    o.observe(el)
    observer.current = o
  }, [])
  return [width, watch]
}

/**
 * A box as wide as its row, whose child draws at that width (#1302): the bars then share the dials'
 * left and right edges in the pane, a kept body and the widget's own column alike.
 * `contain: inline-size` keeps the drawing from widening the box, or the body's narrowest width
 * the pane reports to the shell.
 */
function WidthBox({ children }: { children: (width: number) => ReactNode }) {
  const [width, watch] = useWidth()
  return (
    <div ref={watch} style={{ minWidth: 0, contain: 'inline-size' }}>
      {children(width)}
    </div>
  )
}

const SLOTS = 7
const BARS_H = 86
/** The bars where the body has the room (ROOMY): taller, at the same type size. */
const BARS_H_TALL = 150
const VALUE_H = 12
const LETTER_H = 13

/**
 * Each day's recovery as a bar in its zone's tone, the value above it and the weekday's first
 * letter below; a day with no cycle is an empty slot. `BarChart` from @silas/ui draws one colour
 * with an axis, so the widget draws these few bars itself, from the tone tokens.
 */
function RecoveryBars({
  days,
  width,
  height,
}: {
  days: Good['history']
  width: number
  height: number
}) {
  const shownDays = days.slice(-SLOTS)
  const offset = SLOTS - shownDays.length
  const slot = width / SLOTS
  const barW = Math.min(22, slot - 12)
  const ph = height - VALUE_H - LETTER_H
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${String(width)} ${String(height)}`}
      role="img"
      aria-label="Recovery over the last 7 days"
      style={{ display: 'block' }}
    >
      {shownDays.map((d, i) => {
        const cx = slot * (i + offset) + slot / 2
        const v = d.recovery
        const h = v === null ? 0 : Math.max(2, (ph * Math.min(100, Math.max(0, v))) / 100)
        const top = VALUE_H + ph - h
        return (
          <g key={d.date}>
            {v !== null && (
              <>
                <text
                  x={cx}
                  y={top - 3}
                  textAnchor="middle"
                  style={{
                    fill: 'var(--wb-text-secondary)',
                    fontFamily: 'var(--wb-font-number)',
                    fontSize: 9,
                  }}
                >
                  {v.toFixed(0)}
                </text>
                <rect
                  x={cx - barW / 2}
                  y={top}
                  width={barW}
                  height={h}
                  rx={2}
                  data-tone={recoveryTone(v)}
                  style={{ fill: `var(--wb-tone-${recoveryTone(v)})` }}
                >
                  <title>{`${d.weekday} ${d.date}: recovery ${v.toFixed(0)}%`}</title>
                </rect>
              </>
            )}
            <text
              x={cx}
              y={height - 2}
              textAnchor="middle"
              style={{
                fill: 'var(--wb-text-muted)',
                fontFamily: 'var(--wb-font-number)',
                fontSize: 9,
              }}
            >
              {d.weekday.slice(0, 1)}
            </text>
          </g>
        )
      })}
    </svg>
  )
}

/** Refresh now: WHOOP read again at once, and why not under it when that failed (#1496). */
function RefreshNow() {
  const now = useAction(refresh, { invalidates: [dashboard] })
  return (
    <div style={{ display: 'grid', justifyItems: 'end', gap: 4, marginTop: 6 }}>
      <Button
        disabled={now.isPending}
        onClick={() => {
          now.mutate({})
        }}
      >
        {now.isPending ? 'Refreshing…' : 'Refresh now'}
      </Button>
      {now.error !== null && (
        <p role="alert" style={{ ...failed, fontSize: 11, textAlign: 'right' }}>
          Couldn't refresh: {now.error.message}
        </p>
      )}
    </div>
  )
}

/** One small stat tile of the open "More": a name over a number and its unit. */
function Tile({ title, value, unit }: { title: string; value: string; unit: string }) {
  return (
    // Each in its own cell, so the cards' stacking margin never applies.
    <div>
      <Card title={title}>
        <Stat value={value} {...(value === '--' ? {} : { unit })} />
      </Card>
    </div>
  )
}

/**
 * What "More" holds, laid open wherever the body has the room (#1302, ROOMY): the night's and the
 * day's other numbers as a grid of stat tiles, then Refresh now. No new data: the snapshot's own
 * fields.
 */
function Numbers({ data, fahrenheit }: { data: Good | null; fahrenheit: boolean }) {
  const skin = skinTemp(data?.recovery.skin_temp_c ?? null, fahrenheit)
  return (
    <section aria-label="More" style={{ marginTop: 4 }}>
      <p style={heading}>More</p>
      {data !== null && (
        <div style={tiles}>
          <Tile title="Resting HR" value={n(data.recovery.resting_hr, 0)} unit="bpm" />
          <Tile title="HRV" value={n(data.recovery.hrv_ms, 0)} unit="ms" />
          <Tile title="SpO2" value={n(data.recovery.spo2, 0)} unit="%" />
          <Tile title="Skin temp" value={skin.value} unit={skin.unit} />
          <Tile title="Sleep performance" value={n(data.sleep.performance_pct, 0)} unit="%" />
          <Tile title="Sleep efficiency" value={n(data.sleep.efficiency_pct, 0)} unit="%" />
          <Tile title="Average HR" value={n(data.strain.avg_hr, 0)} unit="bpm" />
          <Tile title="Max HR" value={n(data.strain.max_hr, 0)} unit="bpm" />
        </div>
      )}
      <RefreshNow />
    </section>
  )
}

/** A narrow body's folded line: the rest of the night's numbers and Refresh now. */
function More({ data, fahrenheit }: { data: Good | null; fahrenheit: boolean }) {
  const rec = data?.recovery
  const skin = skinTemp(rec?.skin_temp_c ?? null, fahrenheit)
  return (
    <details style={{ marginTop: 8 }}>
      <summary
        style={{ cursor: 'pointer', fontSize: 11, fontWeight: 700, color: 'var(--wb-text-muted)' }}
      >
        More
      </summary>
      {rec !== undefined && (
        <p style={info}>
          {`RHR ${n(rec.resting_hr, 0)} bpm · SpO2 ${n(rec.spo2, 0)}% · Skin ${skin.value}${skin.unit}`}
        </p>
      )}
      <RefreshNow />
    </details>
  )
}

/** A setup step's text with its backticked parts (a command, a key) as code (#841). */
function StepText({ text }: { text: string }) {
  return <>{text.split('`').map((part, i) => (i % 2 === 1 ? <code key={i}>{part}</code> : part))}</>
}

function ConnectCard() {
  const signIn = useAction(connect, { invalidates: [dashboard] })
  const [message, setMessage] = useState<string | null>(null)
  return (
    <Card>
      <p style={{ ...plain, marginBottom: 10 }}>
        Sign in to WHOOP to see recovery, strain and sleep here.
      </p>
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
          : message !== null && <StepText text={message} />}
      </p>
    </Card>
  )
}
