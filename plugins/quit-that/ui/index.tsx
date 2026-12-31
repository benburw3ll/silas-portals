// Quit That's widget: a row per habit with its name and limit, the last 14 days as small bars,
// today's count and its change against today's limit. A click on a row opens today's card under
// it (a lone habit's stands open at first, #1438): the verdict, the progress bar, the plan, the last use (ticking), "In you now" with a
// half-life, "I want one" and the gear. A habit tracked only (#1364) reads as a count and a dose
// total ("3 · 415 mg") with its 7-day average under its name, and its card has two Stats in the
// progress bar's place, with no verdict, tone or plan.
// "I want one" opens the check-in: one verdict line (the pacing line, else the verdict and its
// numbers), then "Having one" or "I'll wait", with an undo for a while; the rest (the verdict's
// numbers, easing, urges waited out, the approved research, a line from the owner's own numbers or
// the benefits of waiting, or a fresh AI take) waits under a closed "Why" (#1438). A habit with products (#1365) offers them as
// buttons, and "Something else…" (./doses.tsx); what waits for the owner's OK shows on the card,
// and "· 1 to confirm" on the row. The gear edits a habit: name, Telegram aliases,
// plan, amounts, its products (./products.tsx, saved on their own), the waking day pacing spreads
// uses across, benefits, the fresh AI switch, and archiving.
// The last row adds a habit, and has Claude draft its benefits. The header's chip and the compact
// line show the longest streak of days at or under the limit and the habit it is of: the chip in
// words ("4 days on track", "Habit A · 4 days on track" with several). In the grown console (ADR-0069, #1303) the picked habit's
// graphs stand open beside the rows (./board.tsx), the first habit picked to start; a row's click
// picks it as well as opening its card. In the pane a card shows its last 30 days as a chart, and
// the chart is the way into the rest of the graphs; there is no "Graphs" button.
import type { CoreError } from '@silas/sdk/client'
import { useAction, useConnection, useOwner, useQuery } from '@silas/sdk/react'
import {
  Button,
  Card,
  Chip,
  COMPACT_STATE_TEXT,
  COMPACT_STATE_TONE,
  ProgressBar,
  StaleBadge,
  Stat,
  Toggle,
  useNow,
  useWidgetPage,
  WidgetFrame,
  type CompactLine,
  type Tone,
} from '@silas/ui'
import { useEffect, useState, type CSSProperties, type ReactNode, type SyntheticEvent } from 'react'
import type { z } from 'zod'
import {
  addHabit,
  archiveHabit,
  checkIn,
  dashboard,
  draftBenefits,
  freshTake,
  history,
  log,
  MAX_ALIASES,
  MAX_BENEFITS,
  MAX_HALF_LIFE,
  MAX_LIMIT,
  MAX_STEP,
  MIN_HALF_LIFE,
  setBenefits,
  undo,
  UNDO_MINUTES,
  updated,
  updateHabit,
  type Benefit,
  type LimitBy,
  type PlanSettings,
  type Verdict,
} from '../contract.ts'
import {
  benefitsFor,
  doseAverage,
  duration,
  easingLine,
  lastLine,
  minutesSince,
  ordinal,
  pacingLine,
  perDay,
  shortDay,
  toThousandth,
  unitOf,
  verdictEmoji,
  verdictLabel,
  VERDICT_LABEL,
} from '../shared.ts'
import { EvidenceLine, Research } from './evidence.tsx'
import { Board } from './board.tsx'
import {
  doseWhat,
  SomethingElse,
  sizeWords,
  toConfirm,
  WaitingList,
  type DayLogged,
  type OnLogged,
} from './doses.tsx'
import { Graphs, GraphStrip } from './graphs.tsx'
import { num, Products } from './products.tsx'
import { SoberCard } from './sober-card.tsx'
import { headerWords, SoberBoard, SoberPanel, useSoberBoard } from './sober.tsx'

type Data = z.output<(typeof dashboard)['output']>
type Row = Data['habits'][number]
type HabitData = Row['habit']
type StatusData = Row['status']
/** A plan as the forms edit it: a new one names no mode, so it is a step-down plan (#1357). */
type Plan = z.input<typeof PlanSettings>
type BenefitData = z.output<typeof Benefit>
type LimitByData = z.output<typeof LimitBy>

const DEFAULT_PLAN: Plan = { startLimit: null, goal: 0, stepBy: 1, stepEveryDays: 7 }

const TONE: Record<z.output<typeof Verdict>, Tone> = {
  measuring: 'info',
  moderation: 'good',
  'cutting-down': 'good',
  excessive: 'bad',
}

const muted: CSSProperties = { color: 'var(--wb-text-muted)', fontSize: 11, margin: '4px 0' }
const row: CSSProperties = { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }
const field: CSSProperties = {
  padding: '5px 8px',
  borderRadius: 8,
  border: '1px solid var(--wb-control-border)',
  background: 'var(--wb-track)',
  color: 'var(--wb-text)',
  font: 'inherit',
  minWidth: 0,
}
/** A select: its size and shape only; its colours come from the one select rule (the menu tokens). */
const choose: CSSProperties = {
  padding: '5px 8px',
  borderRadius: 8,
  border: '1px solid var(--wb-control-border)',
  font: 'inherit',
  minWidth: 0,
}
const number: CSSProperties = { ...field, width: 52 }
const alert: CSSProperties = { ...muted, color: 'var(--wb-tone-warn-to)' }

/** "07:00" for a minute of the day, as a time field takes it (23:59 at most). */
const timeOfDay = (minute: number): string => {
  const m = Math.min(1439, Math.max(0, minute))
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}
/** The minute of the day a time field holds, or null when it is empty or unreadable. */
const minuteOf = (value: string): number | null => {
  const m = /^(\d{2}):(\d{2})/.exec(value)
  return m === null ? null : Number(m[1]) * 60 + Number(m[2])
}

/** Quit That's clock ticks every minute, so "ago" and "in" times move on their own. */
const EVERY_MINUTE = 60_000

const splitAliases = (text: string) =>
  text
    .split(',')
    .map((a) => a.trim())
    .filter((a) => a !== '')

/** The row's glyph: the name's first character (an emoji stays whole), upper-cased. */
const glyph = (name: string) =>
  (new Intl.Segmenter().segment(name)[Symbol.iterator]().next().value?.segment ?? '?').toUpperCase()

/** "1 day", "28 days". */
const daysText = (n: number) => (n === 1 ? '1 day' : `${String(n)} days`)

/** A habit tracked only (#1357): no limit, verdict, pacing or plan. */
const tracked = (s: StatusData) => s.plan.phase === 'tracking'

/**
 * The day's dose beside the count, "415 mg": while tracking, or when the limit counts uses. To a
 * thousandth, as the products' figures are, so a 0.04 g dose isn't "0 g".
 */
const doseOf = (s: StatusData): string | null =>
  s.amount !== null && s.amountUnit !== null && (tracked(s) || s.limitBy === 'uses')
    ? `${num(s.amount)} ${s.amountUnit}`
    : null

/** The count column: "3 · 415 mg" with a dose, else today's total. */
const countText = (s: StatusData) => {
  const dose = doseOf(s)
  return dose === null ? perDay(s.total) : `${String(s.count)} · ${dose}`
}

/**
 * The 7-day average a habit tracked only shows: with a unit, the server's dose average in it
 * (`avg7Amount`, "380 mg") whatever the limit counts; else `avg7`. Null under 3 days.
 */
function weekAverage(data: Row): { value: number; unit: string | null } | null {
  const s = data.status
  if (s.amountUnit !== null) {
    return s.avg7Amount === null ? null : { value: s.avg7Amount, unit: s.amountUnit }
  }
  return s.avg7 === null ? null : { value: s.avg7, unit: null }
}

/** "7-day average 380 mg", or "No average yet" under 3 days. */
function averageLine(data: Row): string {
  const avg = weekAverage(data)
  if (avg === null) return 'No average yet'
  return `7-day average ${avg.unit === null ? perDay(avg.value) : `${doseAverage(avg.value)} ${avg.unit}`}`
}

/** The row's line under the name: "≤ 2 a day", "Measuring, day 3 of 7". */
function rowLimit(s: StatusData): string {
  if (s.plan.phase === 'tracking') return 'Tracking only'
  if (s.plan.phase === 'measuring' || s.plan.limit === null) {
    return `Measuring, day ${String(s.plan.measuringDay ?? 1)} of 7`
  }
  return `≤ ${String(s.plan.limit)}${unitOf(s)} a day`
}

/** Today's total against today's limit: "1 under", "2 over", "at the limit", a tick; none while measuring. */
function change(s: StatusData): { text: string; label: string; tone: Tone } | null {
  const limit = s.plan.limit
  if (s.plan.phase === 'measuring' || limit === null) return null
  if (limit === 0 && s.total === 0) return { text: '✓', label: 'none today', tone: 'good' }
  if (s.total < limit) {
    const text = `${perDay(limit - s.total)} under`
    return { text, label: text, tone: 'good' }
  }
  if (s.total > limit) {
    const text = `${perDay(s.total - limit)} over`
    return { text, label: text, tone: 'bad' }
  }
  return { text: 'at the limit', label: 'at the limit', tone: 'neutral' }
}

type HistoryDay = z.output<(typeof history)['output']>['habits'][number]['days'][number]

const BARS = 14
const BAR_H = 22
const bars: CSSProperties = {
  display: 'flex',
  alignItems: 'flex-end',
  gap: 2,
  height: BAR_H,
  flex: 'none',
}

/**
 * The last 14 days as small bars on one scale: under or at the limit good, over it bad, today
 * info, a day without a limit neutral. Days before the habit's first entry and its plan are empty.
 * A habit tracked only (`tracking`) has every past day neutral, and with a unit its bars are each
 * day's dose total (#1364).
 */
function DayBars({
  name,
  days,
  planStart,
  tracking = null,
}: {
  name: string
  days: readonly HistoryDay[]
  planStart: string
  /** Tracked only: the unit its bars are in, or null for none; leave out for a plan. */
  tracking?: { unit: string | null } | null
}) {
  const last = days.slice(-BARS)
  const firstEntry = last.find((d) => d.had > 0 || d.waited > 0)?.day
  const firstDay = firstEntry !== undefined && firstEntry < planStart ? firstEntry : planStart
  const unit = tracking?.unit ?? null
  const valueOf = (d: HistoryDay) => (unit === null ? d.total : (d.amount ?? 0))
  const scale = Math.max(1, ...last.map((d) => Math.max(valueOf(d), d.limit ?? 0)))
  const slots: (HistoryDay | null)[] = [
    ...Array.from({ length: BARS - last.length }, () => null),
    ...last.map((d) => (d.day < firstDay ? null : d)),
  ]
  return (
    <span role="img" aria-label={`${name}: the last 14 days`} style={bars}>
      {slots.map((d, i) => {
        const today = i === BARS - 1
        const tone: Tone | null =
          d === null
            ? null
            : today
              ? 'info'
              : tracking !== null || d.limit === null
                ? 'neutral'
                : d.total > d.limit
                  ? 'bad'
                  : 'good'
        const height = d === null ? 2 : Math.max(2, Math.round((valueOf(d) / scale) * BAR_H))
        return (
          <span
            key={i}
            data-bar={tone ?? 'empty'}
            title={
              d === null
                ? undefined
                : unit !== null
                  ? `${shortDay(d.day)}: ${toThousandth(valueOf(d))} ${unit}`
                  : `${shortDay(d.day)}: ${perDay(d.total)}${d.limit === null ? '' : ` of ${String(d.limit)}`}`
            }
            style={{
              width: 4,
              height,
              borderRadius: 1,
              background: tone === null ? 'var(--wb-track)' : `var(--wb-tone-${tone})`,
            }}
          />
        )
      })}
    </span>
  )
}

const list: CSSProperties = {
  listStyle: 'none',
  margin: 0,
  padding: 0,
  background: 'var(--wb-card-bg)',
  border: '1px solid var(--wb-card-border)',
  borderRadius: 'var(--wb-card-radius)',
  overflow: 'hidden',
}
const rowButton: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  width: '100%',
  padding: '8px 10px',
  border: 'none',
  background: 'none',
  color: 'inherit',
  font: 'inherit',
  textAlign: 'left',
  cursor: 'pointer',
  minWidth: 0,
}
const tile: CSSProperties = {
  flex: 'none',
  width: 26,
  height: 26,
  borderRadius: '50%',
  display: 'grid',
  placeItems: 'center',
  background: 'var(--wb-track)',
  border: '1px solid var(--wb-track-border)',
  fontWeight: 600,
  fontSize: 12,
}
const nameCol: CSSProperties = { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }
const ellipsis: CSSProperties = {
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}
const countCol: CSSProperties = {
  flex: 'none',
  minWidth: 52,
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-end',
}
/** The picked row in the grown console: a lighter surface and the selection's edge. */
const pickedRow: CSSProperties = {
  background: 'var(--wb-control-bg)',
  boxShadow: 'inset 2px 0 0 var(--wb-tone-info)',
}

// The grown console's two columns, the rows on the left and the graphs on the right, as Meals
// lays out its own (plugins/meal): each at least COLUMN wide, so a console grown less than two of
// them wraps to one, the rows first.
const COLUMN = 320
const columns: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 24, alignItems: 'start' }
const column = (share: number): CSSProperties => ({
  flex: `${String(share)} 1 0`,
  minWidth: COLUMN,
})

export default function Widget() {
  // Both read again at the owner's midnight too: "today" turns with nothing logged to say so.
  const query = useQuery(dashboard, {}, { refreshOn: [updated], refreshOnDayTurn: true })
  const days = useQuery(history, {}, { refreshOn: [updated], refreshOnDayTurn: true })
  const offline = useConnection() === 'offline'
  const [adding, setAdding] = useState(false)
  // The benefits draft of the habit added last, by name: it outlives the closed form.
  const draft = useAction(draftBenefits, { invalidates: [dashboard] })
  const [added, setAdded] = useState<string | null>(null)
  // Undefined until the owner opens or closes a row: then a lone habit stands open (#1438).
  const [open, setOpen] = useState<string | null | undefined>(undefined)
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set())
  const [picked, setPicked] = useState<string | null>(null)
  // The sober counters stand above the habits (./sober.tsx). Grown, a counter's graphs take the
  // right column: the first counter's to start, until a habit's row or another counter is picked.
  const sober = useSoberBoard()
  const [soberPick, setSoberPick] = useState<string | null | undefined>(undefined)
  const counters = sober.data?.counters ?? []
  const soberShown =
    soberPick === null ? undefined : (counters.find((c) => c.id === soberPick) ?? counters[0])
  const data = query.data
  const rows = data?.habits ?? []
  // One habit opens its card at first, so "I want one" is one press away; several start closed.
  const lone = rows.length === 1 ? (rows[0]?.habit.id ?? null) : null
  const shown = open === undefined ? lone : open
  // The habit with the longest run of days on track, the first among equals (#1438): the chip and
  // the compact line both come from it.
  const best = rows.reduce<Row | undefined>(
    (b, r) => (b === undefined || r.status.streakDays > b.status.streakDays ? r : b),
    undefined,
  )
  const streak = best?.status.streakDays ?? 0
  const onTrack = `${daysText(streak)} on track`
  const chip = rows.length > 1 && best !== undefined ? `${best.habit.name} · ${onTrack}` : onTrack
  // The compact line (#295): that habit's streak, and its count today.
  const compact: CompactLine = offline
    ? { value: '--', state: COMPACT_STATE_TEXT.offline, tone: COMPACT_STATE_TONE.offline }
    : best === undefined
      ? { value: '--', state: COMPACT_STATE_TEXT.empty, tone: COMPACT_STATE_TONE.empty }
      : {
          value: daysText(streak),
          state: `${best.habit.name} · ${String(best.status.count)} today`,
          tone: streak > 0 ? 'good' : 'neutral',
        }
  const daysOf = (id: string) => days.data?.habits.find((h) => h.habitId === id)?.days ?? []
  // Grown (the frame's Expand), the picked habit's graphs are open beside the rows (#469).
  const { page } = useWidgetPage()
  const pick = rows.find((r) => r.habit.id === picked) ?? rows[0]
  return (
    <WidgetFrame
      family="glass"
      title="Quit That"
      width={340}
      page={page ? 'wide' : undefined}
      compact={compact}
      // Loading… only while the first read is on its way: a failed one says so in the body.
      subtitle={
        data === undefined
          ? query.error === null
            ? 'Loading…'
            : undefined
          : rows.length === 0 && counters.length === 0
            ? 'Nothing tracked yet'
            : [...counters.map(headerWords), ...rows.map((r) => r.habit.name)].join(' · ')
      }
      actions={
        <>
          {/* No streak, no chip: "0 days" says nothing (#1278), as in Meals (#1076). */}
          {streak > 0 && (
            <span title="The longest streak: days in a row at or under the limit">
              <Chip tone="good">{chip}</Chip>
            </span>
          )}
          <StaleBadge
            updatedAt={data === undefined ? null : new Date(data.updatedAt)}
            staleAfterMs={30 * 60_000}
            offline={offline}
          />
        </>
      }
    >
      {query.error !== null && (
        // A failed read in Money's style (plugins/money/ui): one red line.
        <p role="alert" style={{ margin: '0 0 8px', fontSize: 13, color: 'var(--wb-tone-bad)' }}>
          {query.error.message}
        </p>
      )}
      {/* One tree in both places, so an open check-in, its undo or unsaved settings survive
          growing the console and shrinking it back: grown, the rows take the left column. */}
      <div data-testid="quit-that-body" style={page ? columns : undefined}>
        <div style={page ? column(4) : undefined}>
          <SoberPanel page={page} picked={soberShown?.id ?? null} onPick={setSoberPick} />
          {data?.habits.length === 0 && !adding && (
            <Card>
              <p style={{ margin: 0 }}>
                Add something you want to quit or cut down on with <b>Add a habit</b>. Then check in
                here, or send its name to the bot, before each one.
              </p>
            </Card>
          )}
          {(data !== undefined || query.error !== null) && (
            <ul aria-label="Habits" style={list}>
              {rows.map((r, i) => (
                <li
                  key={r.habit.id}
                  style={i === 0 ? undefined : { borderTop: '1px solid var(--wb-card-border)' }}
                >
                  <HabitRow
                    data={r}
                    days={daysOf(r.habit.id)}
                    open={shown === r.habit.id}
                    picked={page && soberShown === undefined && pick?.habit.id === r.habit.id}
                    onToggle={() => {
                      setOpen(shown === r.habit.id ? null : r.habit.id)
                      setOpened((ids) => new Set([...ids, r.habit.id]))
                      setPicked(r.habit.id)
                      // The right column is this habit's now.
                      setSoberPick(null)
                    }}
                  />
                  {/* A card stays mounted once opened, so a check-in, its undo or unsaved
                  settings survive opening another row; only the open one shows. */}
                  {(opened.has(r.habit.id) || shown === r.habit.id) && (
                    <div hidden={shown !== r.habit.id} style={{ padding: '0 6px 6px' }}>
                      <HabitCard data={r} readAt={data?.updatedAt ?? null} />
                    </div>
                  )}
                </li>
              ))}
              <li
                style={
                  rows.length === 0 ? undefined : { borderTop: '1px solid var(--wb-card-border)' }
                }
              >
                <button
                  type="button"
                  aria-expanded={adding}
                  style={rowButton}
                  onClick={() => {
                    setAdding((a) => !a)
                    draft.reset()
                  }}
                >
                  <span style={tile} aria-hidden>
                    {adding ? '×' : '+'}
                  </span>
                  <span style={nameCol}>{adding ? 'Close the new habit form' : 'Add a habit'}</span>
                </button>
                {adding && (
                  <div style={{ padding: '0 6px 6px' }}>
                    <AddHabit
                      onAdded={(habit) => {
                        setAdding(false)
                        // Claude drafts the benefits in the background; the card shows them once
                        // saved, and a draft that fails says so here, the form being gone.
                        setAdded(habit.name)
                        draft.mutate({ habit: habit.id })
                      }}
                    />
                  </div>
                )}
                {draft.error !== null && added !== null && (
                  <p role="alert" style={{ ...alert, padding: '0 6px' }}>
                    {`${added} is added, but its benefits weren’t drafted. ${draft.error.message} Its settings can draft them again.`}
                  </p>
                )}
              </li>
            </ul>
          )}
        </div>
        {page && (
          <div style={column(6)}>
            {soberShown !== undefined && sober.data !== undefined ? (
              <SoberBoard c={soberShown} today={sober.data.today} />
            ) : (
              <Board
                habit={pick?.habit ?? null}
                loading={data === undefined && query.error === null}
              />
            )}
          </div>
        )}
      </div>
    </WidgetFrame>
  )
}

/** The cards this portal draws in a console slot, by glance view id (manifest.ts). */
export const cards = { sober: SoberCard }

/** One habit's row: its glyph, name and limit, 14 days of bars, today's count and its change. */
function HabitRow({
  data,
  days,
  open,
  picked = false,
  onToggle,
}: {
  data: Row
  days: readonly HistoryDay[]
  open: boolean
  /** Its graphs stand beside the rows (the grown console). */
  picked?: boolean
  onToggle: () => void
}) {
  const { habit, status: s } = data
  const diff = change(s)
  // A habit tracked only reads as a count and a total, with its 7-day average under the name.
  const track = tracked(s)
  const line = track ? averageLine(data) : rowLimit(s)
  const dose = doseOf(s)
  const today = dose === null ? `${perDay(s.total)} today` : `${String(s.count)} today, ${dose}`
  // What waits on the owner's OK (#1365): the warn tone, the only one a track-only row shows.
  const waits = toConfirm(data.waiting)
  const confirm = waits === 0 ? '' : ` · ${String(waits)} to confirm`
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-current={picked ? 'true' : undefined}
      aria-label={`${habit.name}: ${today}${diff === null ? '' : `, ${diff.label}`}; ${line}${confirm}`}
      style={picked ? { ...rowButton, ...pickedRow } : rowButton}
      onClick={onToggle}
    >
      <span style={tile} aria-hidden>
        {glyph(habit.name)}
      </span>
      <span style={nameCol}>
        <span style={{ ...ellipsis, fontWeight: 600 }}>{habit.name}</span>
        <span style={{ ...ellipsis, ...muted, margin: 0 }}>
          {line}
          {waits > 0 && (
            <>
              {' · '}
              <span data-tone="warn" style={{ color: 'var(--wb-tone-warn)' }}>
                {waits} to confirm
              </span>
            </>
          )}
        </span>
      </span>
      <DayBars
        name={habit.name}
        days={days}
        planStart={habit.planStart}
        tracking={track ? { unit: s.amountUnit } : null}
      />
      <span style={countCol}>
        <span
          style={{
            fontFamily: 'var(--wb-font-number)',
            fontVariantNumeric: 'tabular-nums',
            fontSize: 15,
            fontWeight: 600,
            whiteSpace: 'nowrap',
          }}
        >
          {countText(s)}
        </span>
        {diff !== null && (
          <span
            data-tone={diff.tone}
            style={{ fontSize: 11, whiteSpace: 'nowrap', color: `var(--wb-tone-${diff.tone})` }}
          >
            {diff.text}
          </span>
        )}
      </span>
      <span aria-hidden style={{ flex: 'none', color: 'var(--wb-text-muted)' }}>
        {open ? '⌄' : '›'}
      </span>
    </button>
  )
}

/** The plan under the bar: "Measuring, day 3 of 7", "Drops to 4 on Mon, Nov 10", "At your goal". */
function planMeta(s: StatusData): string {
  const { plan } = s
  if (plan.phase === 'tracking') return 'Tracking only: no limit'
  if (plan.phase === 'measuring') {
    const starts = plan.nextStepOn === null ? '' : ` · plan starts ${shortDay(plan.nextStepOn)}`
    return `Measuring your usual amount, day ${String(plan.measuringDay ?? 1)} of 7${starts}`
  }
  if (plan.phase === 'goal') return plan.limit === 0 ? 'At your goal: none' : 'At your goal'
  const next =
    plan.nextStepOn === null || plan.nextLimit === null
      ? ''
      : `Drops to ${String(plan.nextLimit)} on ${shortDay(plan.nextStepOn)}`
  return plan.held ? `${next} (last step held: over too often)` : next
}

/**
 * "In you now ~180 mg (estimate)" (#1364): the status's estimate decayed by the owner's half-life
 * from when it was read to `now`, so it falls between reads; null without a half-life or a unit.
 */
function inYouNowLine(
  s: StatusData,
  halfLifeMinutes: number | null,
  readAt: string | null,
  now: Date,
): string | null {
  if (s.inYou === null || s.amountUnit === null || halfLifeMinutes === null) return null
  const since = readAt === null ? 0 : Math.max(0, (now.getTime() - Date.parse(readAt)) / 60_000)
  const left = s.inYou * 0.5 ** (since / halfLifeMinutes)
  return `In you now ~${toThousandth(left)} ${s.amountUnit} (estimate)`
}

/** A habit tracked only, in the progress bar's place: today's total and the 7-day average. */
function TrackStats({ data }: { data: Row }) {
  const s = data.status
  const avg = weekAverage(data)
  const dosed = s.amount !== null && s.amountUnit !== null
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, margin: '4px 0' }}>
      <Stat
        label="Today"
        value={dosed ? num(s.amount ?? 0) : perDay(s.total)}
        {...(dosed && s.amountUnit !== null ? { unit: s.amountUnit } : {})}
        {...(dosed ? { sub: `from ${String(s.count)}` } : {})}
      />
      <Stat
        label="7-day average"
        value={avg === null ? '--' : avg.unit === null ? perDay(avg.value) : doseAverage(avg.value)}
        {...(avg?.unit == null ? {} : { unit: avg.unit })}
        sub="a day"
      />
    </div>
  )
}

function HabitCard({ data, readAt }: { data: Row; readAt: string | null }) {
  const timeZone = useOwner()?.timeZone ?? 'UTC'
  const now = useNow(EVERY_MINUTE)
  // Grown, the habit's graphs are open beside the rows: no second way to them here.
  const { page } = useWidgetPage()
  const [view, setView] = useState<'card' | 'check-in' | 'settings' | 'graphs'>('card')
  const { habit, status: s } = data
  // A habit tracked only has no verdict (#1357): a neutral tone, and no tone from its amount.
  const track = tracked(s)
  const tone = s.verdict === null ? 'neutral' : TONE[s.verdict]
  const inYou = inYouNowLine(s, habit.halfLifeMinutes, readAt, now)
  const limit = s.plan.limit
  const filled =
    limit === null
      ? null
      : limit === 0
        ? s.total > 0
          ? 100
          : 0
        : Math.min(100, (s.total / limit) * 100)
  const close = () => {
    setView('card')
  }
  return (
    <Card
      title={habit.name}
      accent={tone}
      aside={
        track ? undefined : (
          <span style={{ fontSize: 11 }}>
            {verdictEmoji(s.verdict)} {verdictLabel(s.verdict)}
          </span>
        )
      }
    >
      {track ? (
        <TrackStats data={data} />
      ) : (
        <ProgressBar
          value={filled}
          label="Today"
          valueText={
            limit === null
              ? `${perDay(s.total)}${unitOf(s)} so far`
              : `${perDay(s.total)} of ${String(limit)}${unitOf(s)}`
          }
          meta={planMeta(s)}
          tone={tone}
        />
      )}
      <p style={muted}>{lastLine(s, timeZone, now)}</p>
      {inYou !== null && (
        <p data-testid="in-you-now" style={muted}>
          {inYou}
        </p>
      )}
      {/* What waits for the owner's OK (#1365), answered here or in Telegram. */}
      <WaitingList items={data.waiting} unit={habit.amountUnit} />
      {view === 'check-in' && (
        <CheckInPanel habit={habit} products={data.products} onClose={close} />
      )}
      {view === 'settings' && (
        <Settings habit={habit} usualHours={data.usualHours} onClose={close} />
      )}
      {view === 'graphs' && <Graphs habit={habit} onClose={close} />}
      {view === 'card' && !page && (
        <GraphStrip
          habit={habit}
          onOpen={() => {
            setView('graphs')
          }}
        />
      )}
      {view === 'card' && (
        <div style={row}>
          <Button
            variant="primary"
            onClick={() => {
              setView('check-in')
            }}
          >
            I want one
          </Button>
          <Button
            aria-label={`Settings for ${habit.name}`}
            onClick={() => {
              setView('settings')
            }}
          >
            ⚙
          </Button>
        </div>
      )}
    </Card>
  )
}

function BenefitList({
  benefits,
  lastAt,
  now,
}: {
  benefits: readonly BenefitData[]
  lastAt: string | null
  now: Date
}) {
  const { earned, ahead } = benefitsFor(benefits, minutesSince(lastAt, now))
  if (earned.length === 0 && ahead.length === 0) {
    return <p style={muted}>No benefits saved yet: add them with ⚙.</p>
  }
  return (
    <>
      <p style={{ margin: '6px 0 2px', fontWeight: 600 }}>If you wait</p>
      <ul style={{ margin: 0, paddingLeft: 16 }}>
        {earned.map((b) => (
          <li key={`e${String(b.afterMinutes)}${b.text}`}>
            ✓ Already ({duration(b.afterMinutes)}): {b.text}
          </li>
        ))}
        {ahead.map((b) => (
          <li key={`a${String(b.afterMinutes)}${b.text}`}>
            In {duration(b.inMinutes)}: {b.text}
          </li>
        ))}
      </ul>
    </>
  )
}

/**
 * A log in words. With a product, what was had first ("✅ Logged Product A 12 oz: 120 mg."); a
 * habit tracked only then says the day's count and dose ("Today 3 · 415 mg."), never a limit
 * (#1365); a habit with a plan says where it stands, as before.
 */
function loggedMessage(
  r: DayLogged,
  s: { limitBy: LimitByData; amountUnit: string | null } | undefined,
  what: string | null = null,
): string {
  if (r.alreadyLogged === true) return 'Already logged from this check-in.'
  if (r.kind === 'waited') {
    const waited = r.waited ?? 0
    return `⏳ Waited out: ${waited === 1 ? '1 urge' : `${String(waited)} urges`} today.`
  }
  if (r.verdict === null) {
    // Tracked only: no limit, so no "measuring" either.
    const dose =
      r.amount !== null && s?.amountUnit != null ? ` · ${num(r.amount)} ${s.amountUnit}` : ''
    return `✅ Logged${what === null ? '' : ` ${what}`}. Today ${String(r.count)}${dose}.`
  }
  const your = what === null ? '✅ Logged: your' : `✅ Logged ${what}. Your`
  if (s?.limitBy === 'amount') {
    // The limit counts the amount: today's total against it.
    const unit = unitOf(s)
    if (r.limit === null) {
      return `${your} ${ordinal(r.count)} today, ${perDay(r.total)}${unit} today. Measuring this week, so no limit yet.`
    }
    const of = ` of ${String(r.limit)}`
    const over =
      r.total > r.limit ? ` That's ${perDay(r.total - r.limit)}${unit} over today's limit.` : ''
    return `${your} ${ordinal(r.count)} today, ${perDay(r.total)}${of}${unit} today.${over}`
  }
  const where =
    r.limit === null
      ? ' Measuring this week, so no limit yet.'
      : r.count < r.limit
        ? ` ${String(r.limit - r.count)} left under today's limit.`
        : r.count === r.limit
          ? " That's today's limit."
          : ` That's ${String(r.count - r.limit)} over today's limit.`
  return `${your} ${ordinal(r.count)} today.${where}`
}

type ProductData = Row['products'][number]

/** A product button's words: "Product A 12 oz · 120 mg". */
const productLabel = (p: ProductData, unit: string | null) =>
  `${p.name} ${sizeWords(p.size, p.sizeName, p.sizeUnit)} · ${num(p.dose)}${unit === null ? '' : ` ${unit}`}`

/** The most product buttons a check-in offers, most used first. */
const PRODUCT_BUTTONS = 4

/**
 * The check-in: where things stand, then the decision. A habit with products (#1365) heads it
 * "Having one" with a button a product, most used first (the first is the view's blue button),
 * then "Something else…" (./doses.tsx); one without keeps "Having one" and its presets.
 */
function CheckInPanel({
  habit,
  products,
  onClose,
}: {
  habit: HabitData
  products: readonly ProductData[]
  onClose: () => void
}) {
  const now = useNow(EVERY_MINUTE)
  const start = useAction(checkIn)
  const fresh = useAction(freshTake)
  const decide = useAction(log, { invalidates: [dashboard] })
  const back = useAction(undo, { invalidates: [dashboard] })
  const [logged, setLogged] = useState<{ entryIds: number[]; text: string; at: number } | null>(
    null,
  )
  const [message, setMessage] = useState<string | null>(null)
  const [other, setOther] = useState(false)
  // The reasoning under the verdict line, closed until asked for (#1438).
  const [why, setWhy] = useState(false)
  const unit = habit.amountUnit
  // Most used first; the owner's order among equals.
  const offered = [...products]
    .map((p, i) => ({ p, i }))
    .sort((a, b) => b.p.uses30 - a.p.uses30 || a.i - b.i)
    .slice(0, PRODUCT_BUTTONS)
    .map(({ p }) => p)
  const { mutate: begin } = start
  const { mutate: askFresh } = fresh
  useEffect(() => {
    begin(
      { habit: habit.id },
      {
        onSuccess: (s) => {
          if (s.freshAi) askFresh({ habit: habit.id })
        },
      },
    )
  }, [begin, askFresh, habit.id])

  const s = start.data
  /** Logs once per check-in: a use (with a product or preset, `method`) or an urge waited out. */
  const choose = (kind: 'had' | 'waited', method?: string, what: string | null = null) => {
    if (s === undefined) return
    decide.mutate(
      {
        habit: habit.id,
        kind,
        checkInId: s.checkInId,
        ...(method === undefined ? {} : { method }),
      },
      {
        onSuccess: (r) => {
          setLogged({ entryIds: [r.entryId], text: loggedMessage(r, s, what), at: Date.now() })
        },
        onError: (err: CoreError) => {
          setMessage(err.message)
        },
      },
    )
  }
  const onLogged: OnLogged = (day, what, entryIds) => {
    setLogged({ entryIds, text: loggedMessage(day, s, what), at: Date.now() })
  }
  const undoAll = async (ids: readonly number[]) => {
    try {
      for (const entryId of ids) await back.mutateAsync({ entryId })
    } catch (err) {
      setMessage((err as CoreError).message)
    }
  }
  const canUndo =
    logged !== null && now.getTime() - logged.at < UNDO_MINUTES * 60_000 && !back.isSuccess
  const waitRow = (
    <>
      <Button
        disabled={s === undefined || decide.isPending}
        onClick={() => {
          choose('waited')
        }}
      >
        I&apos;ll wait
      </Button>
      {s !== undefined && fresh.data === undefined && !fresh.isPending && (
        <Button
          onClick={() => {
            askFresh({ habit: habit.id })
            // The take lands under "Why": asked for, it is shown.
            setWhy(true)
          }}
        >
          ✨ Fresh take
        </Button>
      )}
      <Button onClick={onClose}>Close</Button>
    </>
  )

  // One verdict line, read at the moment of a craving (#1438): the pacing line where there is one
  // ("✅ On pace: one now keeps today at 2 of 2."), else the verdict with its numbers. The rest
  // waits under "Why", in the same words.
  let body: ReactNode
  let reasons: ReactNode = null
  if (start.error !== null) body = <p role="alert">{start.error.message}</p>
  else if (s === undefined) body = <p style={muted}>Checking in…</p>
  else {
    const verdict = (
      <>
        {s.verdict !== null && <b>{VERDICT_LABEL[s.verdict]}:</b>} {s.reason}
      </>
    )
    body = (
      <p data-testid="check-in-verdict" style={{ margin: '6px 0 2px' }}>
        {s.pacing === null ? verdict : pacingLine(s.pacing)}
      </p>
    )
    reasons = (
      <>
        {s.pacing !== null && <p style={{ margin: '2px 0' }}>{verdict}</p>}
        {habit.easingLine && s.easing !== null && (
          <p style={{ margin: '2px 0' }}>{easingLine(s.easing, { unit: unitOf(s) })}</p>
        )}
        {/* The card above already shows today against the limit and the plan's next step (#902). */}
        {s.waited > 0 && <p style={muted}>Urges waited out today: {s.waited}</p>}
        {fresh.data?.text != null ? (
          <p style={{ margin: '6px 0', whiteSpace: 'pre-line' }}>✨ {fresh.data.text}</p>
        ) : s.evidence !== null ? (
          <EvidenceLine evidence={s.evidence} />
        ) : s.inspiration !== null ? (
          // No research fits: a line from the owner's own numbers (#446).
          <div data-testid="check-in-inspiration">
            <p style={{ margin: '6px 0 2px', fontWeight: 600 }}>If you wait</p>
            <p style={{ margin: '2px 0' }}>{s.inspiration.text}</p>
          </div>
        ) : (
          <BenefitList benefits={habit.benefits} lastAt={s.lastAt} now={now} />
        )}
        {fresh.isPending && <p style={muted}>Asking for a fresh take…</p>}
        {fresh.data?.note != null && <p style={muted}>({fresh.data.note})</p>}
        {fresh.error !== null && <p style={alert}>{fresh.error.message}</p>}
      </>
    )
  }

  return (
    <section aria-label={`Check-in for ${habit.name}`} style={{ marginTop: 6 }}>
      {body}
      {message !== null && (
        <p role="alert" style={alert}>
          {message}
        </p>
      )}
      {logged === null && offered.length > 0 && (
        <>
          <p style={{ margin: '6px 0 2px', fontWeight: 600 }}>Having one</p>
          {/* One tap logs one use of a product at its default size, once per check-in. */}
          <div role="group" aria-label="Having one" style={row}>
            {offered.map((p, i) => (
              <Button
                key={p.id}
                variant={i === 0 ? 'primary' : 'default'}
                disabled={s === undefined || decide.isPending}
                onClick={() => {
                  const what = doseWhat({ product: p.name, ...p, unit })
                  choose('had', p.name, what)
                }}
              >
                {productLabel(p, unit)}
              </Button>
            ))}
          </div>
          <div style={{ ...row, marginTop: 6 }}>
            <Button
              aria-expanded={other}
              disabled={s === undefined}
              onClick={() => {
                setOther((o) => !o)
              }}
            >
              Something else…
            </Button>
          </div>
          {other && <SomethingElse habit={habit} unit={unit} onLogged={onLogged} />}
          <div style={{ ...row, marginTop: 6 }}>{waitRow}</div>
        </>
      )}
      {logged === null && offered.length === 0 && (
        <div style={{ ...row, marginTop: 6 }}>
          <Button
            variant="primary"
            disabled={s === undefined || decide.isPending}
            onClick={() => {
              choose('had')
            }}
          >
            Having one
          </Button>
          {waitRow}
        </div>
      )}
      {logged !== null && (
        <>
          <p role="status" style={{ margin: '6px 0' }}>
            {back.isSuccess ? (back.data.undone ? '↩ Undone.' : back.data.message) : logged.text}
          </p>
          <div style={row}>
            {canUndo && (
              <Button
                disabled={back.isPending}
                onClick={() => {
                  void undoAll(logged.entryIds)
                }}
              >
                ↩ Undo
              </Button>
            )}
            <Button variant="primary" onClick={onClose}>
              Done
            </Button>
          </div>
        </>
      )}
      {logged === null && offered.length === 0 && habit.presets.length > 0 && (
        // One tap with a preset logs a use with its amount; "Having one" stays the one primary.
        <div role="group" aria-label="Having one, with a preset" style={{ ...row, marginTop: 6 }}>
          {habit.presets.map((p) => (
            <Button
              key={p.name}
              disabled={s === undefined || decide.isPending}
              onClick={() => {
                choose('had', p.name)
              }}
            >
              {p.name}
            </Button>
          ))}
        </div>
      )}
      {reasons !== null && (
        <details
          data-testid="check-in-why"
          open={why}
          onToggle={(e) => {
            setWhy(e.currentTarget.open)
          }}
          style={{ marginTop: 6 }}
        >
          <summary style={muted}>Why</summary>
          {reasons}
        </details>
      )}
    </section>
  )
}

/** A plan as Save sends it: tracking only names just its mode (#1364); a plan, all its parts. */
const planInput = (plan: Plan): Plan | { mode: 'track' } =>
  plan.mode === 'track' ? { mode: 'track' } : plan

/**
 * The plan's fields: "Just track it" first (#1364), which hides the rest; else measure first or
 * a start limit, the goal, and the steps. Switching tracking off again keeps the plan's parts.
 */
function PlanFields({ plan, onChange }: { plan: Plan; onChange: (plan: Plan) => void }) {
  const num = (value: string, min: number, max: number) =>
    Math.min(max, Math.max(min, Math.round(Number(value) || 0)))
  const measuring = plan.startLimit === null
  const track = plan.mode === 'track'
  return (
    <fieldset style={{ border: 'none', padding: 0, margin: '6px 0' }}>
      <legend style={{ ...muted, padding: 0 }}>Step-down plan</legend>
      <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <input
          type="checkbox"
          checked={track}
          onChange={(e) => {
            onChange({ ...plan, mode: e.currentTarget.checked ? 'track' : 'step-down' })
          }}
        />
        Just track it: no limit and no plan
      </label>
      {!track && <StepDownFields plan={plan} measuring={measuring} num={num} onChange={onChange} />}
    </fieldset>
  )
}

/** A step-down plan's own fields. */
function StepDownFields({
  plan,
  measuring,
  num,
  onChange,
}: {
  plan: Plan
  measuring: boolean
  num: (value: string, min: number, max: number) => number
  onChange: (plan: Plan) => void
}) {
  return (
    <>
      <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <input
          type="checkbox"
          checked={measuring}
          onChange={(e) => {
            onChange({
              ...plan,
              startLimit: e.currentTarget.checked ? null : Math.max(plan.goal, 5),
            })
          }}
        />
        Measure my usual amount for a week first
      </label>
      {!measuring && (
        <label style={row}>
          Start at
          <input
            aria-label="Starting daily limit"
            type="number"
            min={0}
            max={MAX_LIMIT}
            style={number}
            value={plan.startLimit ?? 0}
            onChange={(e) => {
              onChange({ ...plan, startLimit: num(e.currentTarget.value, 0, MAX_LIMIT) })
            }}
          />
          a day
        </label>
      )}
      <div style={row}>
        <label style={row}>
          Drop by
          <input
            aria-label="Step size"
            type="number"
            min={1}
            max={MAX_STEP}
            style={number}
            value={plan.stepBy}
            onChange={(e) => {
              onChange({ ...plan, stepBy: num(e.currentTarget.value, 1, MAX_STEP) })
            }}
          />
        </label>
        <label style={row}>
          every
          <input
            aria-label="Days between steps"
            type="number"
            min={1}
            max={60}
            style={number}
            value={plan.stepEveryDays}
            onChange={(e) => {
              onChange({ ...plan, stepEveryDays: num(e.currentTarget.value, 1, 60) })
            }}
          />
          days,
        </label>
        <label style={row}>
          down to
          <input
            aria-label="Daily goal"
            type="number"
            min={0}
            max={MAX_LIMIT}
            style={number}
            value={plan.goal}
            onChange={(e) => {
              onChange({ ...plan, goal: num(e.currentTarget.value, 0, MAX_LIMIT) })
            }}
          />
          a day
        </label>
      </div>
      <p style={muted}>
        A goal of 0 means quitting. A step is held when you go over on more than 2 days of it.
      </p>
    </>
  )
}

/** The new habit form; `onAdded` closes it and has Claude draft the benefits (the widget's). */
function AddHabit({ onAdded }: { onAdded: (habit: { id: string; name: string }) => void }) {
  const add = useAction(addHabit, { invalidates: [dashboard] })
  const [name, setName] = useState('')
  const [aliases, setAliases] = useState('')
  const [plan, setPlan] = useState<Plan>(DEFAULT_PLAN)
  const [error, setError] = useState<string | null>(null)
  const submit = (e: SyntheticEvent) => {
    e.preventDefault()
    if (name.trim() === '') return
    add.mutate(
      { name, aliases: splitAliases(aliases), plan: planInput(plan) },
      {
        onSuccess: onAdded,
        onError: (err: CoreError) => {
          setError(err.message)
        },
      },
    )
  }
  return (
    <Card title="New habit">
      <form onSubmit={submit}>
        <input
          aria-label="Habit name"
          placeholder="What do you want to cut down on?"
          maxLength={40}
          value={name}
          style={{ ...field, width: '100%', boxSizing: 'border-box' }}
          onChange={(e) => {
            setName(e.currentTarget.value)
          }}
        />
        <input
          aria-label="Aliases"
          placeholder={`Other words for the bot, comma-separated (up to ${String(MAX_ALIASES)})`}
          value={aliases}
          style={{ ...field, width: '100%', boxSizing: 'border-box', marginTop: 6 }}
          onChange={(e) => {
            setAliases(e.currentTarget.value)
          }}
        />
        <PlanFields plan={plan} onChange={setPlan} />
        {error !== null && (
          <p role="alert" style={alert}>
            {error}
          </p>
        )}
        <div style={row}>
          <Button type="submit" variant="primary" disabled={add.isPending || name.trim() === ''}>
            Add
          </Button>
          <span style={muted}>Claude then drafts its benefits (under 1¢, once).</span>
        </div>
      </form>
    </Card>
  )
}

/** Minutes as a number and a unit, for the benefits editor. */
const UNITS = [
  { unit: 'days', minutes: 1440 },
  { unit: 'h', minutes: 60 },
  { unit: 'min', minutes: 1 },
] as const
type Unit = (typeof UNITS)[number]['unit']
const split = (minutes: number): { value: number; unit: Unit } => {
  const u = UNITS.find((x) => minutes % x.minutes === 0) ?? UNITS[2]
  return { value: minutes / u.minutes, unit: u.unit }
}
const toMinutes = (value: number, unit: Unit) =>
  Math.min(
    525_600,
    Math.max(1, Math.round(value * (UNITS.find((x) => x.unit === unit)?.minutes ?? 1))),
  )

function BenefitEditor({
  benefits,
  onChange,
}: {
  benefits: BenefitData[]
  onChange: (benefits: BenefitData[]) => void
}) {
  const set = (i: number, patch: Partial<BenefitData>) => {
    onChange(benefits.map((b, j) => (j === i ? { ...b, ...patch } : b)))
  }
  return (
    <div>
      {benefits.map((b, i) => {
        const after = split(b.afterMinutes)
        // The text on its own line, so it has the widget's width; its timing and kind below.
        return (
          <div key={i} style={{ marginBottom: 8 }}>
            <input
              aria-label={`Benefit ${String(i + 1)}: text`}
              placeholder="What waiting this long brings"
              maxLength={200}
              style={{ ...field, width: '100%', boxSizing: 'border-box' }}
              value={b.text}
              onChange={(e) => {
                set(i, { text: e.currentTarget.value })
              }}
            />
            <div style={{ ...row, marginTop: 4 }}>
              <span style={{ ...muted, margin: 0 }}>after</span>
              <input
                aria-label={`Benefit ${String(i + 1)}: after`}
                type="number"
                min={1}
                style={number}
                value={after.value}
                onChange={(e) => {
                  set(i, {
                    afterMinutes: toMinutes(Number(e.currentTarget.value) || 1, after.unit),
                  })
                }}
              />
              <select
                aria-label={`Benefit ${String(i + 1)}: unit`}
                style={choose}
                value={after.unit}
                onChange={(e) => {
                  set(i, { afterMinutes: toMinutes(after.value, e.currentTarget.value as Unit) })
                }}
              >
                {UNITS.map((u) => (
                  <option key={u.unit} value={u.unit}>
                    {u.unit}
                  </option>
                ))}
              </select>
              <select
                aria-label={`Benefit ${String(i + 1)}: kind`}
                style={choose}
                value={b.kind}
                onChange={(e) => {
                  set(i, { kind: e.currentTarget.value === 'physical' ? 'physical' : 'mental' })
                }}
              >
                <option value="mental">mental</option>
                <option value="physical">physical</option>
              </select>
              <Button
                aria-label={`Remove benefit ${String(i + 1)}`}
                onClick={() => {
                  onChange(benefits.filter((_, j) => j !== i))
                }}
              >
                ✕
              </Button>
            </div>
          </div>
        )
      })}
      {benefits.length < MAX_BENEFITS && (
        <Button
          onClick={() => {
            onChange([...benefits, { afterMinutes: 60, kind: 'mental', text: '' }])
          }}
        >
          + Benefit
        </Button>
      )}
    </div>
  )
}

/** A half-life typed in hours as minutes (#1364): null when empty, NaN when not a number. */
const halfLifeOf = (hours: string): number | null =>
  hours.trim() === '' ? null : Math.round(Number(hours) * 60)
const halfLifeOk = (minutes: number | null) =>
  minutes === null || (minutes >= MIN_HALF_LIFE && minutes <= MAX_HALF_LIFE)

/**
 * What the limit counts, the unit and the half-life "In you now" reads (#1364); the products the
 * check-in logs with follow (#1359).
 */
function AmountFields({
  unit,
  limitBy,
  halfLife,
  onUnit,
  onLimitBy,
  onHalfLife,
}: {
  unit: string
  limitBy: LimitByData
  /** In hours, as typed. */
  halfLife: string
  onUnit: (unit: string) => void
  onLimitBy: (limitBy: LimitByData) => void
  onHalfLife: (hours: string) => void
}) {
  return (
    <fieldset style={{ border: 'none', padding: 0, margin: '6px 0' }}>
      <legend style={{ ...muted, padding: 0 }}>Amounts</legend>
      <div style={row}>
        <label style={row}>
          Limit counts
          <select
            aria-label="Limit counts"
            value={limitBy}
            style={choose}
            onChange={(e) => {
              onLimitBy(e.currentTarget.value === 'amount' ? 'amount' : 'uses')
            }}
          >
            <option value="uses">uses</option>
            <option value="amount">amount</option>
          </select>
        </label>
        <label style={row}>
          Unit
          <input
            aria-label="Unit"
            placeholder="such as mg"
            maxLength={20}
            value={unit}
            style={{ ...field, width: 110 }}
            onChange={(e) => {
              onUnit(e.currentTarget.value)
            }}
          />
        </label>
      </div>
      <label style={{ ...row, marginTop: 6 }}>
        Half-life
        <input
          aria-label="Half-life in hours"
          type="number"
          min={0}
          step="any"
          value={halfLife}
          style={number}
          onChange={(e) => {
            onHalfLife(e.currentTarget.value)
          }}
        />
        hours <span style={{ ...muted, margin: 0 }}>optional</span>
      </label>
      {!halfLifeOk(halfLifeOf(halfLife)) && (
        <p role="alert" style={alert}>
          A half-life is from 10 minutes to a week (168 hours).
        </p>
      )}
    </fieldset>
  )
}

/** The usual hours the cue comes before (#514), as the habit's settings say them. */
function usualHoursLine(hours: readonly number[]): string {
  if (hours.length === 0) return 'Usual hours: not enough check-ins yet.'
  // In 12-hour time, as the day's start and end pickers show it (#904).
  const said = hours.map((h) => `${String(h % 12 === 0 ? 12 : h % 12)} ${h < 12 ? 'AM' : 'PM'}`)
  return `Usual hours: ${said.join(' and ')}.`
}

/** A half-life in hours, as the field shows it: 300 minutes is "5"; none is empty. */
const halfLifeHours = (minutes: number | null): string =>
  minutes === null ? '' : String(Math.round((minutes / 60) * 100) / 100)

/**
 * Changed in the form since it opened (`was`), and not to what the hub holds now: only that goes
 * back with Save.
 */
function edited(mine: unknown, was: unknown, now: unknown): boolean {
  const m = JSON.stringify(mine)
  return m !== JSON.stringify(was) && m !== JSON.stringify(now)
}

function Settings({
  habit,
  usualHours,
  onClose,
}: {
  habit: HabitData
  usualHours: readonly number[]
  onClose: () => void
}) {
  const save = useAction(updateHabit, { invalidates: [dashboard] })
  const saveBenefits = useAction(setBenefits, { invalidates: [dashboard] })
  const draft = useAction(draftBenefits, { invalidates: [dashboard] })
  const remove = useAction(archiveHabit, { invalidates: [dashboard] })
  const [name, setName] = useState(habit.name)
  const [aliases, setAliases] = useState(habit.aliases.join(', '))
  const [plan, setPlan] = useState<Plan>(habit.plan)
  const [wakeStart, setWakeStart] = useState(habit.wakeStart)
  const [wakeEnd, setWakeEnd] = useState(habit.wakeEnd)
  const [unit, setUnit] = useState(habit.amountUnit ?? '')
  const [limitBy, setLimitBy] = useState<LimitByData>(habit.limitBy)
  const [halfLife, setHalfLife] = useState(halfLifeHours(habit.halfLifeMinutes))
  const [benefits, setList] = useState<BenefitData[]>(habit.benefits)
  // The habit as the form opened on it. A field goes back with Save only when the owner changed
  // it here, so what changed elsewhere meanwhile (Silas, the new habit's benefits draft) stays.
  const [opened] = useState(habit)
  const [confirmArchive, setConfirmArchive] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // While a product is open, its Save is the view's one blue button.
  const [editingProduct, setEditingProduct] = useState(false)
  const planChanged = edited(plan, opened.plan, habit.plan)
  const limitByChanged = edited(limitBy, opened.limitBy, habit.limitBy)
  const windowOk = wakeStart < wakeEnd
  const newUnit = unit.trim() === '' ? null : unit.trim()
  const newHalfLife = halfLifeOf(halfLife)
  const okHalfLife = halfLifeOk(newHalfLife)
  const busy = save.isPending || saveBenefits.isPending || draft.isPending || remove.isPending
  const failed = (err: CoreError) => {
    setError(err.message)
  }

  const submit = async (e: SyntheticEvent) => {
    e.preventDefault()
    setError(null)
    try {
      const newAliases = splitAliases(aliases)
      await save.mutateAsync({
        habit: habit.id,
        // The name and the aliases too: an alias Silas added meanwhile stays.
        ...(edited(name, opened.name, habit.name) ? { name } : {}),
        ...(edited(newAliases, opened.aliases, habit.aliases) ? { aliases: newAliases } : {}),
        ...(planChanged ? { plan: planInput(plan) } : {}),
        // The waking window paces the day; changing it keeps the plan's start.
        ...(edited(wakeStart, opened.wakeStart, habit.wakeStart) ? { wakeStart } : {}),
        ...(edited(wakeEnd, opened.wakeEnd, habit.wakeEnd) ? { wakeEnd } : {}),
        // The unit keeps the plan; what the limit counts restarts it. Products save on their own.
        ...(edited(newUnit, opened.amountUnit, habit.amountUnit) ? { amountUnit: newUnit } : {}),
        ...(limitByChanged ? { limitBy } : {}),
        // The half-life keeps the plan; empty clears it. Saved only when the owner changed it.
        ...(edited(
          halfLife,
          halfLifeHours(opened.halfLifeMinutes),
          halfLifeHours(habit.halfLifeMinutes),
        )
          ? { halfLifeMinutes: newHalfLife }
          : {}),
      })
      const kept = benefits.filter((b) => b.text.trim() !== '')
      if (edited(kept, opened.benefits, habit.benefits)) {
        await saveBenefits.mutateAsync({ habit: habit.id, benefits: kept })
      }
      onClose()
    } catch (err) {
      failed(err as CoreError)
    }
  }

  return (
    <form
      aria-label={`Settings for ${habit.name}`}
      style={{ marginTop: 6 }}
      onSubmit={(e) => {
        void submit(e)
      }}
    >
      {/* Each box says what it is above it; a placeholder alone is cut off in the column (#904). */}
      <label style={{ display: 'block' }}>
        <span style={{ ...muted, display: 'block' }}>Name</span>
        <input
          maxLength={40}
          value={name}
          style={{ ...field, width: '100%', boxSizing: 'border-box' }}
          onChange={(e) => {
            setName(e.currentTarget.value)
          }}
        />
      </label>
      <label style={{ display: 'block', marginTop: 6 }}>
        <span style={{ ...muted, display: 'block' }}>
          Other words for the bot (comma-separated)
        </span>
        <input
          value={aliases}
          style={{ ...field, width: '100%', boxSizing: 'border-box' }}
          onChange={(e) => {
            setAliases(e.currentTarget.value)
          }}
        />
      </label>
      <PlanFields plan={plan} onChange={setPlan} />
      {planChanged && <p style={muted}>Saving a new plan restarts it from today.</p>}
      <AmountFields
        unit={unit}
        limitBy={limitBy}
        halfLife={halfLife}
        onUnit={setUnit}
        onLimitBy={setLimitBy}
        onHalfLife={setHalfLife}
      />
      {limitByChanged && (
        <p style={muted}>Changing what the limit counts restarts the plan from today.</p>
      )}
      <Products habit={habit} onEditing={setEditingProduct} />
      <div style={{ ...row, margin: '6px 0' }}>
        <label style={row}>
          Day starts
          <input
            aria-label="Day starts"
            type="time"
            style={field}
            value={timeOfDay(wakeStart)}
            onChange={(e) => {
              const m = minuteOf(e.currentTarget.value)
              if (m !== null) setWakeStart(m)
            }}
          />
        </label>
        <label style={row}>
          Day ends
          <input
            aria-label="Day ends"
            type="time"
            style={field}
            value={timeOfDay(wakeEnd)}
            onChange={(e) => {
              const m = minuteOf(e.currentTarget.value)
              if (m !== null) setWakeEnd(m)
            }}
          />
        </label>
      </div>
      <p style={windowOk ? muted : alert}>
        {windowOk
          ? "Pacing spreads today's uses across these hours. Changing them keeps the plan."
          : 'The day must start before it ends.'}
      </p>
      <label style={{ ...row, justifyContent: 'space-between', margin: '6px 0' }}>
        <span>Fresh AI take on every check-in</span>
        <Toggle
          label="Fresh AI take on every check-in"
          checked={habit.freshAi}
          disabled={busy}
          onChange={(on) => {
            save.mutate({ habit: habit.id, freshAi: on }, { onError: failed })
          }}
        />
      </label>
      <p style={muted}>
        Off: ask for one with ✨ when you want it. Either way it costs a small fraction of a cent.
      </p>
      <label style={{ ...row, justifyContent: 'space-between', margin: '6px 0' }}>
        <span>Show easing in check-ins</span>
        <Toggle
          label="Show easing in check-ins"
          checked={habit.easingLine}
          disabled={busy}
          onChange={(on) => {
            save.mutate({ habit: habit.id, easingLine: on }, { onError: failed })
          }}
        />
      </label>
      <p style={muted}>
        One line on whether it is getting easier, from your own numbers. No AI. Keeps the plan.
      </p>
      <label style={{ ...row, justifyContent: 'space-between', margin: '6px 0' }}>
        <span>Cue before my usual hours</span>
        <Toggle
          label="Cue before my usual hours"
          checked={habit.cueBefore}
          disabled={busy}
          onChange={(on) => {
            save.mutate({ habit: habit.id, cueBefore: on }, { onError: failed })
          }}
        />
      </label>
      <label style={{ ...row, margin: '6px 0' }}>
        Cue with
        <select
          aria-label="Cue with"
          value={habit.cueLadder}
          disabled={busy}
          style={choose}
          onChange={(e) => {
            const cueLadder = e.currentTarget.value === 'cue' ? 'cue' : 'message'
            save.mutate({ habit: habit.id, cueLadder }, { onError: failed })
          }}
        >
          <option value="message">a message</option>
          <option value="cue">a light, then a message</option>
        </select>
      </label>
      <p style={muted}>{usualHoursLine(usualHours)}</p>
      <p style={muted}>
        A quarter of an hour before, a check-in ends it. Its nudge also needs to be on in the Nudges
        card. No AI.
      </p>
      <p style={{ margin: '8px 0 4px', fontWeight: 600 }}>Benefits of waiting</p>
      <BenefitEditor benefits={benefits} onChange={setList} />
      <div style={{ ...row, marginTop: 6 }}>
        <Button
          disabled={busy}
          onClick={() => {
            draft.mutate(
              { habit: habit.id },
              {
                onSuccess: (h) => {
                  setList(h.benefits)
                },
                onError: failed,
              },
            )
          }}
        >
          {draft.isPending ? 'Drafting…' : 'Re-draft with AI'}
        </Button>
      </div>
      <Research habit={habit} />
      {error !== null && (
        <p role="alert" style={alert}>
          {error}
        </p>
      )}
      <div style={{ ...row, marginTop: 8 }}>
        <Button
          type="submit"
          variant={editingProduct ? 'default' : 'primary'}
          disabled={busy || name.trim() === '' || !windowOk || !okHalfLife}
        >
          Save
        </Button>
        <Button onClick={onClose}>Cancel</Button>
        <Button
          disabled={busy}
          onClick={() => {
            if (!confirmArchive) {
              setConfirmArchive(true)
              return
            }
            remove.mutate({ habit: habit.id }, { onError: failed })
          }}
        >
          {confirmArchive ? 'Sure? Archive' : 'Archive'}
        </Button>
      </div>
    </form>
  )
}
