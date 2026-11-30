// Meal's calendar (the owner's ask, 2026-11-26): the last four weeks from meal.recent as days to
// press, Monday first. Each day shows its body figure (what was trained lit, a sleeper on a rest
// day, the heavy figure on a fail day) over a thin bar for the food; under the grid, the pressed
// day's panel (today's until one is pressed), then the training over the four weeks, the stats
// and the items missed most. A day already ended is put right in its panel: its training chips
// and its Fail day switch. Inline styles and the family's tokens only (#358).
import { useAction, useQuery } from '@silas/sdk/react'
import { Num, ProgressBar, type Tone } from '@silas/ui'
import { useState, type CSSProperties, type ReactNode } from 'react'
import {
  dashboard,
  DAYS,
  failDay,
  failDaysRead,
  recent,
  train,
  trainingChoices,
  updated,
  type Day,
  type Recent,
} from '../contract.ts'
import { splitItem } from '../glance.ts'
import { isRestName, MUSCLES, musclesOf, type Muscle } from '../muscles.ts'
import { ExtraList } from './extras.tsx'
import { BodyPair, RestFigure, SoftFigure } from './figure.tsx'
import {
  BAD,
  card,
  days,
  ellipsis,
  FAINT,
  GOOD,
  HOVER,
  INFO,
  label,
  muted,
  pill,
  plain,
  PRIMARY,
  Quiet,
  TRACK,
  WARN,
  WEEKDAY,
} from './styles.tsx'

type RecentDay = Recent['days'][number]
type State = RecentDay['state']
type Unit = Recent['weightUnit']

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const DAY_MS = 86_400_000

/** A date's day of the month and its month's short name, read from the text (no time zone). */
const partsOf = (date: string) => ({
  dom: Number(date.slice(8, 10)),
  month: MONTHS[Number(date.slice(5, 7)) - 1] ?? '',
})

/** A date's weekday, read in UTC so no time zone moves it. */
const weekdayOf = (date: string): Day =>
  DAYS[(new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7] ?? 'Mon'

/** The date of `day` in the week starting on Monday `week`. */
const dateIn = (week: string, day: Day): string =>
  new Date(Date.parse(`${week}T00:00:00Z`) + DAYS.indexOf(day) * DAY_MS).toISOString().slice(0, 10)

/** A weigh-in as it reads: one decimal at most. */
const weightText = (w: number) => String(Math.round(w * 10) / 10)

/**
 * WHOOP's recovery zones, copied from the WHOOP portal (`recoveryTone` in plugins/whoop/scores.ts,
 * which its body in plugins/whoop/ui/index.tsx colours the recovery by): green from 67, yellow
 * from 34, red below. Copied, never imported: portals reach each other through core only.
 */
const recoveryColour = (score: number): string => (score >= 67 ? GOOD : score >= 34 ? WARN : BAD)

/** Hours slept as whole hours and minutes. */
const hoursMinutes = (hours: number) => {
  const minutes = Math.round(hours * 60)
  return { h: Math.floor(minutes / 60), m: minutes % 60 }
}

/** Hours slept in words: "7 h 10 min", "7 h", "45 min". */
function sleepWords(hours: number): string {
  const { h, m } = hoursMinutes(hours)
  if (h === 0) return `${String(m)} min`
  return m === 0 ? `${String(h)} h` : `${String(h)} h ${String(m)} min`
}

/**
 * A day's WHOOP numbers in words, the parts WHOOP has: "recovery 62%", "sleep 7 h 10 min" (or the
 * sleep performance with no hours), "strain 11.4". Empty with none, and when WHOOP is off.
 */
function whoopWords(d: RecentDay): string[] {
  const parts: string[] = []
  if (d.recovery !== null) parts.push(`recovery ${String(Math.round(d.recovery))}%`)
  if (d.sleepHours !== null) parts.push(`sleep ${sleepWords(d.sleepHours)}`)
  else if (d.sleepPct !== null) parts.push(`sleep ${String(Math.round(d.sleepPct))}%`)
  if (d.strain !== null) parts.push(`strain ${d.strain.toFixed(1)}`)
  return parts
}

/** What a day's figure is. */
type Look =
  { kind: 'fail' } | { kind: 'rest' } | { kind: 'body'; lit: ReadonlySet<Muscle>; dim: boolean }

const ALL: ReadonlySet<Muscle> = new Set(MUSCLES)
const NONE: Look = { kind: 'body', lit: new Set(), dim: true }

const isRestDay = (trained: readonly string[]) =>
  trained.length === 1 && isRestName(trained[0] ?? '')

/**
 * What was trained as a figure: a rest day's sleeper, or the body with its muscles lit. A day
 * whose names light no muscle lights them all, faint. Null when nothing was trained.
 */
function trainedLook(trained: readonly string[]): Look | null {
  if (trained.length === 0) return null
  if (isRestDay(trained)) return { kind: 'rest' }
  const lit = musclesOf(trained)
  return lit.length === 0
    ? { kind: 'body', lit: ALL, dim: true }
    : { kind: 'body', lit: new Set(lit), dim: false }
}

/**
 * A day's figure on the grid: none for a day to come, nor for one not tracked unless its training
 * was put right afterwards.
 */
function lookOf(d: RecentDay): Look | null {
  if (d.state === 'future') return null
  if (d.state === 'untracked') return trainedLook(d.trained)
  if (d.state === 'failed') return { kind: 'fail' }
  return trainedLook(d.trained) ?? NONE
}

const isRestChoice = (name: string) => name.trim().toLowerCase() === 'rest'

/**
 * The split's days and Rest as chips, those in `trained` lit: under the checklist for the day in
 * progress, and in the day panel for a day already ended. A tap adds a day or takes it off; Rest
 * replaces the rest, and a split day replaces Rest; `onLog` gets the day's training after it. A
 * day the plan's split no longer has stays logged until a tap, which drops it. Nothing with no
 * split.
 */
export function TrainingChips(props: {
  split: readonly string[]
  trained: readonly string[]
  /** The group's name. */
  name: string
  /** The words before the chips, with something logged and with nothing. */
  words: { logged: string; none: string }
  busy: boolean
  onLog: (next: string[]) => void
  style?: CSSProperties
}) {
  if (props.split.length === 0) return null
  const choices = trainingChoices(props.split)
  const kept = props.trained.filter((t) => choices.includes(t))
  const on = new Set(kept)
  const flip = (name: string) => {
    props.onLog(
      on.has(name)
        ? kept.filter((t) => t !== name)
        : isRestChoice(name)
          ? [name]
          : [...kept.filter((t) => !isRestChoice(t)), name],
    )
  }
  return (
    <div
      role="group"
      aria-label={props.name}
      style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 5, ...props.style }}
    >
      <span style={{ ...label, marginRight: 2 }}>
        {kept.length === 0 ? props.words.none : props.words.logged}
      </span>
      {choices.map((name) => (
        <button
          key={name}
          type="button"
          aria-pressed={on.has(name)}
          disabled={props.busy}
          onClick={() => {
            flip(name)
          }}
          style={on.has(name) ? pill(PRIMARY, 'var(--wb-control-primary-text)') : pill()}
        >
          {name}
        </button>
      ))}
    </div>
  )
}

/**
 * A day already ended, put right (the owner's ask, 2026-11-26): its training on the same chips as
 * today's and its Fail day switch, each saved at once (meal.train and meal.fail_day with the day's
 * date) and the calendar drawn again. Its food ticks stay as they were.
 */
function PastDay({ d, split }: { d: RecentDay; split: readonly string[] }) {
  const log = useAction(train, { invalidates: [recent, dashboard] })
  const fail = useAction(failDay, { invalidates: [recent, dashboard, failDaysRead] })
  const failed = d.state === 'failed'
  const error = log.error ?? fail.error
  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <TrainingChips
        split={split}
        trained={d.trained}
        name={`Trained on ${WEEKDAY[d.day]}`}
        words={{ logged: 'Trained', none: 'Trained?' }}
        busy={log.isPending}
        onLog={(next) => {
          log.mutate({ split: next, date: d.date })
        }}
      />
      <div>
        <button
          type="button"
          role="switch"
          aria-checked={failed}
          title={
            failed
              ? `Take back the fail day on ${WEEKDAY[d.day]}`
              : `Count ${WEEKDAY[d.day]} as a fail day: it won't be a perfect day`
          }
          disabled={fail.isPending}
          onClick={() => {
            fail.mutate({ failed: !failed, date: d.date })
          }}
          style={{
            ...pill(undefined, failed ? BAD : 'var(--wb-text)'),
            borderColor: failed ? BAD : 'var(--wb-control-border)',
          }}
        >
          <span
            aria-hidden="true"
            style={{
              width: 7,
              height: 7,
              borderRadius: '50%',
              boxSizing: 'border-box',
              border: `1px solid ${failed ? BAD : FAINT}`,
              background: failed ? BAD : 'transparent',
            }}
          />
          Fail day
        </button>
      </div>
      {error !== null && (
        <p role="alert" style={{ ...label, color: WARN, margin: 0 }}>
          {error.message}
        </p>
      )}
    </div>
  )
}

function Figure({ look, height, rest }: { look: Look; height: number; rest: number }) {
  if (look.kind === 'fail') return <SoftFigure height={height} />
  if (look.kind === 'rest') return <RestFigure width={rest} />
  return <BodyPair lit={look.lit} height={height} dim={look.dim} />
}

const STATE_WORDS: Record<State, string> = {
  perfect: 'perfect',
  partial: 'partly done',
  missed: 'nothing ticked',
  failed: 'fail day',
  untracked: 'not tracked',
  today: 'today',
  future: 'to come',
}

/** "trained Push + Legs", "rest day", or null with nothing logged. */
function trainedWords(trained: readonly string[]): string | null {
  if (trained.length === 0) return null
  return isRestDay(trained) ? 'rest day' : `trained ${trained.join(' + ')}`
}

/**
 * A day in words, for its button: "Wed 25 Nov: perfect, 12 of 12, trained Pull, 81.4 kg,
 * recovery 62%, sleep 7 h 10 min, strain 11.4".
 */
export function dayWords(d: RecentDay, unit: Unit): string {
  const { dom, month } = partsOf(d.date)
  const parts = [STATE_WORDS[d.state]]
  if (d.done !== null && d.due !== null) parts.push(`${String(d.done)} of ${String(d.due)}`)
  const trained = trainedWords(d.trained)
  if (trained !== null) parts.push(trained)
  if (d.weight !== null && unit !== null) parts.push(`${weightText(d.weight)} ${unit}`)
  parts.push(...whoopWords(d))
  return `${d.day} ${String(dom)} ${month}: ${parts.join(', ')}`
}

/** The food's share done of an ended or running day, 0 to 1; null when it wasn't logged. */
const shareOf = (d: RecentDay): number | null =>
  d.done === null || d.due === null ? null : d.due === 0 ? 0 : d.done / d.due

/**
 * The bar along a day's foot: its fill the share done, its colour the state. A day with nothing
 * ticked and a fail day run the whole width, so their tone shows with nothing done. None on a
 * day not tracked or to come.
 */
function barOf(d: RecentDay): { share: number; color: string; opacity: number } | null {
  switch (d.state) {
    case 'perfect':
      return { share: 1, color: GOOD, opacity: 1 }
    case 'partial':
      return { share: shareOf(d) ?? 0, color: WARN, opacity: 1 }
    case 'missed':
      return { share: 1, color: BAD, opacity: 0.5 }
    case 'failed':
      return { share: 1, color: BAD, opacity: 1 }
    case 'today':
      return { share: shareOf(d) ?? 0, color: PRIMARY, opacity: 1 }
    case 'untracked':
    case 'future':
      return null
  }
}

const TONE: Record<State, Tone> = {
  perfect: 'good',
  partial: 'warn',
  missed: 'bad',
  failed: 'bad',
  untracked: 'neutral',
  today: 'info',
  future: 'neutral',
}

/**
 * The sizes the grid's days and figures take on the page and in the pane. The sleeper is as wide
 * as its day's cell lets it be, up to `rest`: drawn flat, it needs the width to read.
 */
const SIZE = {
  page: { cell: 84, figure: 46, rest: 84 },
  pane: { cell: 72, figure: 40, rest: 76 },
}

/** One day on the grid: a button that picks it for the panel. */
function DayCell(props: {
  d: RecentDay
  unit: Unit
  selected: boolean
  page: boolean
  onPick: () => void
}) {
  const { d } = props
  const [hot, setHot] = useState(false)
  const size = props.page ? SIZE.page : SIZE.pane
  const future = d.state === 'future'
  const today = d.state === 'today'
  const look = lookOf(d)
  const bar = barOf(d)
  const words = dayWords(d, props.unit)
  const border = today
    ? `1px solid ${PRIMARY}`
    : d.state === 'untracked'
      ? `1px dashed ${FAINT}`
      : '1px solid var(--wb-card-border)'
  const on = (v: boolean) => () => {
    setHot(v)
  }
  return (
    <button
      type="button"
      aria-label={words}
      title={words}
      aria-pressed={props.selected}
      disabled={future}
      onClick={props.onPick}
      onMouseEnter={on(true)}
      onMouseLeave={on(false)}
      onFocus={on(true)}
      onBlur={on(false)}
      style={{
        ...plain,
        position: 'relative',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: '100%',
        minWidth: 0,
        height: size.cell,
        padding: '15px 2px 9px',
        overflow: 'hidden',
        borderRadius: 10,
        border,
        background: future ? 'transparent' : hot ? HOVER : 'var(--wb-card-bg)',
        opacity: future ? 0.35 : 1,
        cursor: future ? 'default' : 'pointer',
        outline: props.selected ? `2px solid ${INFO}` : 'none',
        outlineOffset: -1,
        transition: 'background 120ms',
      }}
    >
      <span
        aria-hidden="true"
        style={{
          position: 'absolute',
          top: 4,
          left: 7,
          fontSize: 11,
          lineHeight: '13px',
          color: today ? PRIMARY : 'var(--wb-text-muted)',
          fontWeight: today ? 700 : 400,
        }}
      >
        {partsOf(d.date).dom}
      </span>
      {look !== null && <Figure look={look} height={size.figure} rest={size.rest} />}
      {bar !== null && (
        <span
          aria-hidden="true"
          style={{
            position: 'absolute',
            left: 7,
            right: 7,
            bottom: 5,
            height: 3,
            borderRadius: 2,
            background: TRACK,
            overflow: 'hidden',
          }}
        >
          <span
            style={{
              display: 'block',
              height: '100%',
              width: `${String(Math.round(bar.share * 100))}%`,
              background: bar.color,
              opacity: bar.opacity,
              borderRadius: 2,
            }}
          />
        </span>
      )}
    </button>
  )
}

/** The panel's state words at the right of its head line. */
function stateText(d: RecentDay): string {
  const counts = d.done === null || d.due === null ? null : `${String(d.done)} of ${String(d.due)}`
  switch (d.state) {
    case 'perfect':
      return 'Perfect'
    case 'failed':
      return 'Fail day'
    case 'untracked':
      return 'Not tracked'
    case 'future':
      return 'To come'
    case 'today':
      return counts === null ? 'Today' : `Today · ${counts}`
    case 'partial':
    case 'missed':
      return counts ?? ''
  }
}

/** The head line's state in its tone: perfect, a fail day and today; the rest muted. */
const STATE_COLOUR: Partial<Record<State, string>> = { perfect: GOOD, failed: BAD, today: PRIMARY }

/** How many missed items the panel names before "and N more". */
const MISSED_SHOWN = 6

/**
 * The day's recovery, sleep and strain from WHOOP, numbers in the number face and the recovery in
 * WHOOP's zones: "Recovery 62% · Sleep 7 h 10 min · Strain 11.4", the parts WHOOP lacks left out.
 * Nothing for a day with none, and when WHOOP is off. Only the numbers: no advice or judgement.
 */
function WhoopLine({ d, style }: { d: RecentDay; style: CSSProperties }) {
  const parts: ReactNode[] = []
  if (d.recovery !== null) {
    parts.push(
      <span key="recovery">
        <span style={muted}>Recovery</span>{' '}
        <span style={{ color: recoveryColour(d.recovery) }}>
          <Num>{Math.round(d.recovery)}</Num>%
        </span>
      </span>,
    )
  }
  if (d.sleepHours !== null) {
    const { h, m } = hoursMinutes(d.sleepHours)
    parts.push(
      <span key="sleep">
        <span style={muted}>Sleep</span>{' '}
        {h > 0 && (
          <>
            <Num>{h}</Num> h
          </>
        )}
        {h > 0 && m > 0 && ' '}
        {(m > 0 || h === 0) && (
          <>
            <Num>{m}</Num> min
          </>
        )}
      </span>,
    )
  } else if (d.sleepPct !== null) {
    parts.push(
      <span key="sleep">
        <span style={muted}>Sleep</span> <Num>{Math.round(d.sleepPct)}</Num>%
      </span>,
    )
  }
  if (d.strain !== null) {
    parts.push(
      <span key="strain">
        <span style={muted}>Strain</span> <Num>{d.strain.toFixed(1)}</Num>
      </span>,
    )
  }
  if (parts.length === 0) return null
  return (
    <p style={style}>
      {parts.flatMap((p, i) =>
        i === 0
          ? [p]
          : [
              <span key={`dot${String(i)}`} style={muted}>
                {' · '}
              </span>,
              p,
            ],
      )}
    </p>
  )
}

/** The pressed day: its figure large with what was trained, and its food, misses and weigh-in. */
function DayPanel(props: {
  d: RecentDay
  unit: Unit
  week: string
  /** The day the checklist shows now: it needs no button to show it. */
  listDay: Day
  onDay: (d: Day) => void
  /** The plan's split, for an ended day's training chips. */
  split: readonly string[]
}) {
  const { d, unit } = props
  const { dom, month } = partsOf(d.date)
  const look = d.state === 'future' ? NONE : (lookOf(d) ?? NONE)
  const trained = isRestDay(d.trained)
    ? 'Rest day'
    : d.trained.length > 0
      ? d.trained.join(' · ')
      : 'No training logged'
  const ended = d.state !== 'today' && d.state !== 'future'
  const share = shareOf(d)
  const logged = share !== null
  const pct = share === null || d.due === 0 ? null : Math.round(share * 100)
  const thisWeek =
    d.state !== 'future' && d.day !== props.listDay && dateIn(props.week, d.day) === d.date
  const missed = d.missed.map((x) => splitItem(x.replace(/^[^:]*:\s*/, '')).name)
  const line: CSSProperties = { margin: 0, fontSize: 12 }
  return (
    <section aria-label="The day" style={{ ...card, marginTop: 10, padding: '12px 14px' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
        <span style={{ ...ellipsis, fontWeight: 600 }}>
          {WEEKDAY[d.day]} · {month} {dom}
        </span>
        <span style={{ fontSize: 12, flex: 'none', color: STATE_COLOUR[d.state] ?? muted.color }}>
          {stateText(d)}
        </span>
      </div>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: '12px 20px',
          marginTop: 10,
        }}
      >
        <figure
          style={{
            margin: 0,
            flex: '0 0 auto',
            width: 150,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <div style={{ height: 132, display: 'flex', alignItems: 'center' }}>
            <Figure look={look} height={132} rest={150} />
          </div>
          <figcaption
            style={{ ...muted, fontSize: 12, textAlign: 'center', overflowWrap: 'anywhere' }}
          >
            {trained}
          </figcaption>
        </figure>
        <div
          style={{
            flex: '1 1 180px',
            minWidth: 0,
            display: 'grid',
            gap: 12,
            alignContent: 'start',
          }}
        >
          {logged ? (
            <ProgressBar
              value={pct}
              label={`Food on ${d.day} ${String(dom)} ${month}`}
              caption={
                <>
                  <Num>{d.done ?? 0}</Num> of <Num>{d.due ?? 0}</Num> foods
                </>
              }
              valueText={pct === null ? '--' : `${String(pct)}%`}
              tone={TONE[d.state]}
            />
          ) : (
            ended && <p style={{ ...line, ...muted }}>This day&apos;s food wasn&apos;t logged.</p>
          )}
          {ended &&
            logged &&
            (missed.length === 0 ? (
              <p style={{ ...line, ...muted }}>Nothing missed</p>
            ) : (
              <div>
                <div style={{ ...label, marginBottom: 4 }}>Missed</div>
                <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 3 }}>
                  {missed.slice(0, MISSED_SHOWN).map((name, i) => (
                    <li
                      key={`${String(i)}:${name}`}
                      style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}
                    >
                      <span
                        aria-hidden="true"
                        style={{
                          width: 5,
                          height: 5,
                          borderRadius: '50%',
                          flex: 'none',
                          background: BAD,
                          opacity: 0.6,
                        }}
                      />
                      <span style={ellipsis}>{name}</span>
                    </li>
                  ))}
                  {missed.length > MISSED_SHOWN && (
                    <li style={{ ...label, paddingLeft: 13 }}>
                      and {missed.length - MISSED_SHOWN} more
                    </li>
                  )}
                </ul>
              </div>
            ))}
          {d.extras.length > 0 && (
            <div>
              <div style={{ ...label, marginBottom: 4 }}>Extra food</div>
              <ExtraList extras={d.extras} />
            </div>
          )}
          {unit !== null &&
            d.state !== 'future' &&
            (d.weight === null ? (
              <p style={{ ...line, ...muted }}>No weigh-in</p>
            ) : (
              <p style={line}>
                <span style={muted}>Weight</span> <Num>{weightText(d.weight)}</Num> {unit}
              </p>
            ))}
          <WhoopLine d={d} style={line} />
          {ended && <PastDay key={d.date} d={d} split={props.split} />}
          {thisWeek && (
            <div>
              <Quiet
                hot={PRIMARY}
                size={12}
                onClick={() => {
                  props.onDay(d.day)
                }}
              >
                Show this day&apos;s list
              </Quiet>
            </div>
          )}
        </div>
      </div>
    </section>
  )
}

/** The training over the four weeks: a row per split day, with its figure, count and last day. */
function TrainingRows({ training }: { training: Recent['training'] }) {
  return (
    <section aria-label="Training, last four weeks" style={{ ...card, marginTop: 10 }}>
      <div style={{ ...label, marginBottom: 6 }}>Training, last four weeks</div>
      {training.length === 0 ? (
        <p style={{ ...muted, fontSize: 12, margin: 0 }}>
          No training logged yet. Tap what you trained under the checklist, or tell Silas.
        </p>
      ) : (
        training.map((t, i) => {
          const look = trainedLook([t.split]) ?? NONE
          return (
            <div
              key={t.split}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                padding: '5px 0',
                borderTop: i === 0 ? 'none' : '1px solid var(--wb-card-border)',
              }}
            >
              <span
                style={{
                  width: 34,
                  height: 28,
                  flex: 'none',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Figure look={look} height={28} rest={34} />
              </span>
              <span style={ellipsis}>{t.split}</span>
              <span style={{ ...muted, fontSize: 12, flex: 'none' }}>
                <Num>{t.days}</Num> {t.days === 1 ? 'day' : 'days'}
              </span>
              <span style={{ ...muted, fontSize: 12, flex: 'none', width: 48, textAlign: 'right' }}>
                {weekdayOf(t.last)} {partsOf(t.last).dom}
              </span>
            </div>
          )
        })
      )}
    </section>
  )
}

function Key({ swatch, children }: { swatch: CSSProperties; children: ReactNode }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
      <span aria-hidden="true" style={{ flex: 'none', boxSizing: 'border-box', ...swatch }} />
      {children}
    </span>
  )
}

const barKey = (background: string, opacity = 1): CSSProperties => ({
  width: 12,
  height: 3,
  borderRadius: 2,
  background,
  opacity,
})

function Tile({ name, value }: { name: string; value: string }) {
  return (
    <div style={{ ...card, marginTop: 0, padding: '8px 10px' }}>
      <div style={label}>{name}</div>
      <div style={{ fontSize: 18, fontWeight: 600 }}>
        <Num>{value}</Num>
      </div>
    </div>
  )
}

/**
 * The last four weeks from meal.recent. `week` is the week in progress's Monday, `day` the day
 * the checklist shows and `onDay` shows another day of the week there; on the page the days are
 * taller and the figures larger.
 */
export function History(props: {
  page?: boolean
  week: string
  day: Day
  onDay: (d: Day) => void
  /** The plan's split, for an ended day's training chips; none without one. */
  split?: readonly string[]
}) {
  const page = props.page === true
  const query = useQuery(recent, {}, { refreshOn: [updated] })
  const [picked, setPicked] = useState<string | null>(null)
  const r = query.data
  if (query.error !== null) return <p role="alert">{query.error.message}</p>
  if (r === undefined) return <p style={{ ...muted, marginTop: 12 }}>Loading…</p>
  const logged = r.days.some((d) => d.done !== null && d.state !== 'today')
  const shown =
    r.days.find((d) => d.date === picked && d.state !== 'future') ??
    r.days.find((d) => d.date === r.today)
  return (
    <section aria-label="History" style={{ marginTop: 12 }}>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '4px 12px',
          marginBottom: 8,
        }}
      >
        <span style={label}>Last four weeks</span>
        <span style={{ display: 'flex', flexWrap: 'wrap', gap: 10, ...label }}>
          <Key swatch={barKey(GOOD)}>perfect</Key>
          <Key swatch={barKey(WARN)}>partial</Key>
          <Key swatch={barKey(BAD)}>fail day</Key>
          <Key swatch={{ width: 12, height: 9, borderRadius: 3, border: `1px dashed ${FAINT}` }}>
            not tracked
          </Key>
        </span>
      </div>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(7, minmax(0, 1fr))',
          gap: page ? 6 : 5,
        }}
      >
        {DAYS.map((d) => (
          <div key={d} style={{ ...label, textAlign: 'center' }}>
            {d.slice(0, 1)}
          </div>
        ))}
        {r.days.map((d) => (
          <DayCell
            key={d.date}
            d={d}
            unit={r.weightUnit}
            selected={d.date === shown?.date}
            page={page}
            onPick={() => {
              setPicked(d.date)
            }}
          />
        ))}
      </div>
      {shown !== undefined && (
        <DayPanel
          d={shown}
          unit={r.weightUnit}
          week={props.week}
          listDay={props.day}
          onDay={props.onDay}
          split={props.split ?? []}
        />
      )}
      <TrainingRows training={r.training} />
      {!logged ? (
        <p style={{ ...muted, fontSize: 12, margin: '12px 2px 0' }}>
          No days logged yet. Each morning the day before lands here, and Silas reads the same
          record.
        </p>
      ) : (
        <>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(3, 1fr)',
              gap: 6,
              marginTop: 10,
            }}
          >
            <Tile name="Perfect" value={String(r.perfectDays)} />
            <Tile name="Best run" value={String(r.bestStreak)} />
            <Tile name="Done" value={r.donePct === null ? '–' : `${String(r.donePct)}%`} />
          </div>
          {r.missedMost.length > 0 && (
            <div style={card}>
              <div style={{ ...label, marginBottom: 4 }}>Most missed</div>
              {r.missedMost.map((m) => (
                <div key={m.item} style={{ display: 'flex', gap: 8, padding: '3px 0' }}>
                  <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{m.item}</span>
                  <span style={{ ...muted, flex: 'none' }}>{days(m.missed)}</span>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  )
}
