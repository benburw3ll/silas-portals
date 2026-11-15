// Quit That's graphs board (#469): the portal's page on the hub screen. One switch for 30 or 90
// days rules the whole board; the comparison of every habit comes first across the full width,
// then a panel per active habit with its name, its 7-day average, its trend in words, its day
// chart and its hour pattern. The grid fits as many 420 px columns as the page has room for and
// falls to one column on a narrow page. The charts are the Graphs view's own (graphs.tsx).
import { useConnection, useQuery } from '@silas/sdk/react'
import { RangePicker } from '@silas/ui'
import { useState, type CSSProperties } from 'react'
import { series, updated } from '../contract.ts'
import { perDay } from '../shared.ts'
import {
  Compare,
  DayChart,
  dayWhat,
  HourPattern,
  muted,
  RANGES,
  rangeDays,
  row,
  summary,
  trendLine,
  type HabitName,
  type Range,
} from './graphs.tsx'

/** A panel in the glass family's card look, drawn here: `Card` spaces cards as a stack. The
 *  board and its panels are `div` regions, not `section`s: the shell's width check reads a
 *  `section > div[style]` as the frame's body (apps/ui focus.test.tsx). */
const panel: CSSProperties = {
  minWidth: 0,
  background: 'var(--wb-card-bg)',
  border: '1px solid var(--wb-card-border)',
  borderRadius: 'var(--wb-card-radius)',
  padding: 'var(--wb-card-padding)',
}
const grid: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 420px), 1fr))',
  alignItems: 'start',
  gap: 12,
}
/** The drawing boxes' widths: about a panel's and the page's, so the charts keep the ring's
 *  proportions and text size instead of growing tall as the panel widens. */
const PANEL_W = 420
const BOARD_W = 900
const heading: CSSProperties = { margin: 0, fontSize: 13, fontWeight: 600 }
const numberFont: CSSProperties = {
  fontFamily: 'var(--wb-font-number)',
  fontVariantNumeric: 'tabular-nums',
}

/** The page's body: `habits` are the active habits the widget already has, `null` while loading. */
export function Board({ habits }: { habits: readonly HabitName[] | null }) {
  const [range, setRange] = useState<Range>('30 days')
  const days = rangeDays(range)
  const offline = useConnection() === 'offline'
  return (
    <div role="region" aria-label="Graphs for every habit" data-testid="graphs-board">
      <div style={{ ...row, justifyContent: 'space-between', marginBottom: 12 }}>
        <h2 style={heading}>Graphs</h2>
        <RangePicker options={RANGES} value={range} onChange={setRange} label="Range" />
      </div>
      {offline && (
        <p style={muted}>Core is not reachable right now; the graphs show what was last loaded.</p>
      )}
      {habits === null ? (
        <p style={muted}>Loading…</p>
      ) : habits.length === 0 ? (
        <p style={muted}>No habits yet. Add one in the ring, and its graphs show here.</p>
      ) : (
        <div style={grid}>
          <div role="region" aria-label="Every habit" style={{ ...panel, gridColumn: '1 / -1' }}>
            <h3 style={heading}>Every habit</h3>
            <p style={muted}>Each habit’s 7-day average on one scale.</p>
            <Compare days={days} w={BOARD_W} />
          </div>
          {habits.map((h) => (
            <HabitPanel key={h.id} habit={h} days={days} />
          ))}
        </div>
      )}
    </div>
  )
}

/** One habit's panel: its name and 7-day average, its trend in words, its two charts. */
function HabitPanel({ habit, days }: { habit: HabitName; days: 30 | 90 }) {
  const q = useQuery(series, { habit: habit.id, days }, { refreshOn: [updated] })
  const s = q.data
  const avg = s?.days.at(-1)?.avg7 ?? null
  const empty = s?.days.every((d) => d.had === null) === true
  return (
    <div role="region" aria-label={habit.name} data-testid="graphs-panel" style={panel}>
      <div style={{ ...row, justifyContent: 'space-between' }}>
        <h3 style={{ ...heading, minWidth: 0, overflowWrap: 'anywhere' }}>{habit.name}</h3>
        {avg !== null && !empty && (
          <span style={muted}>
            7-day average{' '}
            <span style={{ ...numberFont, color: 'var(--wb-text)' }}>{perDay(avg)}</span> a day
          </span>
        )}
      </div>
      {q.error !== null && <p role="alert">{q.error.message}</p>}
      {s === undefined ? (
        q.error === null && <p style={muted}>Loading…</p>
      ) : empty ? (
        <p style={muted}>No entries yet.</p>
      ) : (
        <>
          <p data-testid="graph-trend" style={{ ...muted, color: 'var(--wb-text)' }}>
            {trendLine(s)}
          </p>
          <p style={muted}>{summary(s)}</p>
          <DayChart name={habit.name} what={dayWhat(habit)} data={s} w={PANEL_W} />
          <HourPattern name={habit.name} hours={s.hours} w={PANEL_W} />
        </>
      )}
    </div>
  )
}
