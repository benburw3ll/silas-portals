// Quit That's graphs in the grown console (#469, #1303): beside the habits, the picked habit's
// panel (its name, its 7-day average, its trend and range in words, its day chart, its products
// and its hour pattern), then every habit's 7-day average compared. A habit with a unit reads in
// it (#1366). One switch for 30 or 90 days rules both. The charts are the Graphs view's own
// (graphs.tsx).
import { useConnection, useQuery } from '@silas/sdk/react'
import { RangePicker } from '@silas/ui'
import { useState, type CSSProperties } from 'react'
import { series, updated } from '../contract.ts'
import {
  Compare,
  grouped,
  groupedAverage,
  HabitGraphs,
  muted,
  RANGES,
  rangeDays,
  row,
  unitOfHabit,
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
/** The drawing boxes' width: about a panel's, so the charts keep the ring's proportions and text
 *  size instead of growing tall as the panel widens. */
const PANEL_W = 420
const heading: CSSProperties = { margin: 0, fontSize: 13, fontWeight: 600 }
const numberFont: CSSProperties = {
  fontFamily: 'var(--wb-font-number)',
  fontVariantNumeric: 'tabular-nums',
}

/** The graphs beside the habits: `habit` is the picked one, `null` with none or while `loading`. */
export function Board({ habit, loading }: { habit: HabitName | null; loading: boolean }) {
  const [range, setRange] = useState<Range>('30 days')
  const days = rangeDays(range)
  const offline = useConnection() === 'offline'
  return (
    <div role="region" aria-label="Graphs" data-testid="graphs-board">
      <div style={{ ...row, justifyContent: 'space-between', marginBottom: 12 }}>
        <h2 style={heading}>Graphs</h2>
        <RangePicker options={RANGES} value={range} onChange={setRange} label="Range" />
      </div>
      {offline && (
        <p style={muted}>Core is not reachable right now; the graphs show what was last loaded.</p>
      )}
      {loading ? (
        <p style={muted}>Loading…</p>
      ) : habit === null ? (
        <p style={muted}>No habits yet. Add one, and its graphs show here.</p>
      ) : (
        <div style={{ display: 'grid', gap: 12 }}>
          {/* Keyed by the habit, so a new pick starts on its own series. */}
          <HabitPanel key={habit.id} habit={habit} days={days} />
          <div role="region" aria-label="Every habit" style={panel}>
            <h3 style={heading}>Every habit</h3>
            {/* Its note says whether the habits share one scale (#1366). */}
            <Compare days={days} w={PANEL_W} />
          </div>
        </div>
      )}
    </div>
  )
}

/** One habit's panel: its name and 7-day average, its trend in words, its two charts. */
function HabitPanel({ habit, days }: { habit: HabitName; days: 30 | 90 }) {
  // The grown console stays open for days: read again at the owner's midnight too.
  const q = useQuery(
    series,
    { habit: habit.id, days },
    { refreshOn: [updated], refreshOnDayTurn: true },
  )
  const s = q.data
  // With a unit, the average of its dose total in that unit (#1366).
  const unit = unitOfHabit(habit)
  const today = s?.days.at(-1)
  const avg = (unit === null ? today?.avg7 : today?.avg7Amount) ?? null
  const empty = s?.days.every((d) => d.had === null) === true
  return (
    <div role="region" aria-label={habit.name} data-testid="graphs-panel" style={panel}>
      <div style={{ ...row, justifyContent: 'space-between' }}>
        <h3 style={{ ...heading, minWidth: 0, overflowWrap: 'anywhere' }}>{habit.name}</h3>
        {avg !== null && !empty && (
          <span data-testid="graph-average-words" style={muted}>
            7-day average{' '}
            <span style={{ ...numberFont, color: 'var(--wb-text)' }}>
              {unit === null ? grouped(avg) : `${groupedAverage(avg)} ${unit}`}
            </span>{' '}
            a day
          </span>
        )}
      </div>
      {q.error !== null && <p role="alert">{q.error.message}</p>}
      {s === undefined ? (
        q.error === null && <p style={muted}>Loading…</p>
      ) : empty ? (
        <p style={muted}>No entries yet.</p>
      ) : (
        <HabitGraphs habit={habit} data={s} w={PANEL_W} />
      )}
    </div>
  )
}
