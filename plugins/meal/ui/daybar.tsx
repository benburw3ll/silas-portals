// The day bar (#1348, the owner's ask of 2026-11-29): which day the body shows, and the way to
// another one. An arrow steps back a day or forward, the Left and Right keys do the same while
// the bar has the focus, "Today" comes back to the day in progress, and under them the seven days
// of the shown day's week, each with how it went, press one to open it (its name starts "Show",
// so it never reads the same as that day's button on the calendar). It reaches back to the
// calendar's first day and never past the day in progress. Inline styles and the family's tokens
// only (#358).
import { Num } from '@silas/ui'
import { DAYS } from '../contract.ts'
import {
  barOf,
  dayWords,
  mondayOf,
  partsOf,
  shiftDate,
  weekdayOf,
  type RecentDay,
  type Unit,
} from './calendar.tsx'
import { label, pill, plain, PRIMARY, Quiet, TRACK } from './styles.tsx'

export function DayBar(props: {
  /** The day shown. */
  date: string
  /** The meal day in progress: the last day that can be shown. */
  today: string
  /** The first day that can be shown: the calendar's first. */
  from: string
  /** The calendar's days, for how each day of the week went; none until they are read. */
  days: readonly RecentDay[] | undefined
  unit: Unit
  onDate: (date: string) => void
}) {
  const { date, today, from } = props
  const { dom, month } = partsOf(date)
  const back = date > from
  const forward = date < today
  const week = mondayOf(date)
  const byDate = new Map((props.days ?? []).map((d) => [d.date, d]))
  const step = (n: number) => {
    props.onDate(shiftDate(date, n))
  }
  return (
    <div
      role="group"
      aria-label="Day"
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft' && back) {
          e.preventDefault()
          step(-1)
        } else if (e.key === 'ArrowRight' && forward) {
          e.preventDefault()
          step(1)
        }
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
        <Quiet
          label="Previous day"
          size={18}
          disabled={!back}
          onClick={() => {
            step(-1)
          }}
        >
          ‹
        </Quiet>
        <span
          data-testid="day-shown"
          aria-live="polite"
          style={{ minWidth: 104, textAlign: 'center', fontSize: 14, fontWeight: 600 }}
        >
          {weekdayOf(date)} · {month} <Num>{dom}</Num>
        </span>
        <Quiet
          label="Next day"
          size={18}
          disabled={!forward}
          onClick={() => {
            step(1)
          }}
        >
          ›
        </Quiet>
        <span style={{ flex: 1 }} />
        {date === today ? (
          <span style={label}>Today</span>
        ) : (
          <button
            type="button"
            onClick={() => {
              props.onDate(today)
            }}
            style={pill()}
          >
            Today
          </button>
        )}
      </div>
      <div
        role="group"
        aria-label="The week"
        style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 4, marginTop: 8 }}
      >
        {DAYS.map((d, i) => {
          const at = shiftDate(week, i)
          const info = byDate.get(at)
          const bar = info === undefined ? null : barOf(info)
          const off = at > today || at < from
          const on = at === date
          const { dom: n, month: m } = partsOf(at)
          return (
            <button
              key={d}
              type="button"
              aria-label={`Show ${info === undefined ? `${d} ${String(n)} ${m}` : dayWords(info, props.unit)}`}
              aria-pressed={on}
              disabled={off}
              onClick={() => {
                props.onDate(at)
              }}
              style={{
                ...plain,
                textAlign: 'center',
                padding: '2px 0',
                opacity: off ? 0.35 : 1,
                cursor: off ? 'default' : 'pointer',
              }}
            >
              <div
                style={{
                  fontSize: 11,
                  color: on ? PRIMARY : 'var(--wb-text-muted)',
                  fontWeight: on ? 600 : 400,
                }}
              >
                {d.slice(0, 1)}
              </div>
              <div
                style={{
                  height: 4,
                  borderRadius: 2,
                  marginTop: 4,
                  background: TRACK,
                  overflow: 'hidden',
                }}
              >
                {bar !== null && (
                  <div
                    style={{
                      height: '100%',
                      width: `${String(Math.round(bar.share * 100))}%`,
                      background: bar.color,
                      opacity: bar.opacity,
                    }}
                  />
                )}
              </div>
            </button>
          )
        })}
      </div>
    </div>
  )
}
