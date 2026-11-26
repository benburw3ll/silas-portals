// To-do's widget (#1096, ADR-0055): an easy list of the day, with the Backlog beside it. It reads
// todo.board (again on every todo.updated), and todo.days for a day other than today. From the
// top: one add line, the timer strip while a timer runs, then the day (‹ and › step one day at a
// time) and the Backlog, two columns from 520 px (the console's pane is 656) and one below. Under
// them, folded and one press away each: Shopping, the numbers and today's blocks, one finding,
// the categories, photo to list, and done and dropped. On the portal's full page (#1098) the
// add line and the strip stay on top, the week takes the middle (ui/week.tsx: seven days side by
// side and the Backlog), and the same folds sit under it, with the patterns and notes. The
// console card is `cards.card` (ui/card.tsx).
import { useConnection, useOwner } from '@silas/sdk/react'
import { COMPACT_STATE_TEXT, StaleBadge, useWidgetPage, WidgetFrame } from '@silas/ui'
import { useState, type ReactNode } from 'react'
import type { Board, Finding } from '../contract.ts'
import { manifest } from '../manifest.ts'
import { AddLine } from './add.tsx'
import { AreasPanel } from './areas.tsx'
import { OverviewCard } from './card.tsx'
import { BacklogColumn, DayColumn } from './day.tsx'
import { useBoard, useShopping, useWidth } from './hooks.ts'
import { Fold } from './list.tsx'
import { TimerStrip, Trail } from './now.tsx'
import { Numbers, PastTasks } from './numbers.tsx'
import { FindingCard, PatternsPanel, useOneFinding } from './patterns.tsx'
import { PhotoPanel } from './photo.tsx'
import { RoomsFold } from './rooms.tsx'
import { ShoppingSection } from './shopping.tsx'
import { muted, stack } from './styles.ts'
import { backlogOf, timeOfDay, todaysTasks } from './time.ts'
import { Week, weekDays, weekOf } from './week.tsx'

/** Two columns from this body width (the console's pane is 656). */
const TWO_FROM = 520
/** How the body lays out: one column, two (the pane), or the week (the full page). */
type Layout = 1 | 2 | 'week'

function Body(props: { b: Board; cols: Layout; width: number; timeZone: string | undefined }) {
  const { b, cols, timeZone } = props
  // The day being looked at: null is today, so the view follows the day when it turns.
  const [viewing, setViewing] = useState<string | null>(null)
  const day = viewing ?? b.day
  // The week on the full page, by its Monday: null is this week, so it follows the week's turn.
  const [week, setWeek] = useState<string | null>(null)
  const from = week ?? weekOf(b.day)
  // The row the add line points at ("already on the list"), until the next line is typed.
  const [pointed, setPointed] = useState<string | null>(null)
  const finding = useOneFinding(b)
  const shop = useShopping()

  const adding =
    cols === 'week' ? (
      <AddLine
        b={b}
        viewDay={b.day}
        shownDays={weekDays(from)}
        onPoint={setPointed}
        onShow={(shown) => {
          const monday = weekOf(shown ?? b.day)
          setWeek(monday === weekOf(b.day) ? null : monday)
        }}
      />
    ) : (
      <AddLine b={b} viewDay={day} onPoint={setPointed} onShow={setViewing} />
    )
  const strip = <TimerStrip b={b} timeZone={timeZone} />
  const dayCol = <DayColumn b={b} day={day} onStep={setViewing} pointed={pointed} />
  const backlog = <BacklogColumn b={b} pointed={pointed} />

  const shopping = (
    <Fold label="Shopping" count={shop.data?.items.length}>
      {() => <ShoppingSection titled={false} />}
    </Fold>
  )
  const numbers = (
    <Fold label="Numbers">
      {() => (
        <div style={stack(14)}>
          <Numbers areas={b.areas} />
          <Trail b={b} />
        </div>
      )}
    </Fold>
  )
  const found = (f: Finding) => (
    <FindingCard finding={f} areas={b.areas} tasks={b.tasks} day={b.day} />
  )
  const noticed = finding !== null && <Fold label="About your list">{() => found(finding)}</Fold>
  const categories = (
    <Fold label="Categories" count={b.areas.length}>
      {() => <AreasPanel areas={b.areas} />}
    </Fold>
  )
  const photo = (
    <Fold label="Photo to list">
      {(close) => <PhotoPanel areas={b.areas} rooms={b.rooms} onDone={close} />}
    </Fold>
  )
  const past = <Fold label="Done and dropped">{() => <PastTasks areas={b.areas} />}</Fold>
  // On the full page only: the patterns, the notes and "What am I missing?".
  const patternsAndNotes = (
    <Fold label="Patterns and notes">{() => <PatternsPanel areas={b.areas} />}</Fold>
  )
  const folds = (
    <div style={stack(0)} data-folds="">
      {shopping}
      {numbers}
      {noticed}
      {cols === 'week' && patternsAndNotes}
      {categories}
      <RoomsFold b={b} />
      {photo}
      {past}
    </div>
  )

  const top: ReactNode = (
    <>
      {adding}
      {strip}
    </>
  )
  if (cols === 1)
    return (
      <div style={stack(14)} data-col="only">
        {top}
        {dayCol}
        {backlog}
        {folds}
      </div>
    )

  if (cols === 'week')
    return (
      <div style={stack(14)}>
        {top}
        <Week b={b} from={from} onWeek={setWeek} pointed={pointed} width={props.width} />
        {folds}
      </div>
    )

  return (
    <div style={stack(14)}>
      {top}
      <div
        style={{
          display: 'grid',
          // The day leads; the Backlog keeps room for its titles beside their starts.
          gridTemplateColumns: 'minmax(0, 1.15fr) minmax(0, 1fr)',
          gap: 20,
          alignItems: 'start',
          minWidth: 0,
        }}
      >
        <div style={stack(14)} data-col="day">
          {dayCol}
        </div>
        <div style={stack(14)} data-col="backlog">
          {backlog}
        </div>
      </div>
      {folds}
    </div>
  )
}

export default function Widget() {
  const q = useBoard()
  const offline = useConnection() === 'offline'
  const owner = useOwner()
  const { page } = useWidgetPage()
  const [width, watch] = useWidth()
  // The full page is the week whatever it measures; the rest goes by its width.
  const cols: Layout = page ? 'week' : width >= TWO_FROM ? 2 : 1
  const b = q.data
  const s = b?.running ?? null
  const today = b === undefined ? [] : todaysTasks(b)
  const open = today.filter((t) => t.status === 'open').length
  const ticked = today.length - open
  const subtitle =
    s !== null
      ? s.pausedAt !== null
        ? `${s.kind === 'break' ? 'Break' : 'Timer'} paused`
        : s.untimed
          ? `Timer since ${timeOfDay(s.startedAt, owner?.timeZone)}`
          : `${s.kind === 'break' ? 'Break' : 'Timer'} until ${timeOfDay(s.endsAt, owner?.timeZone)}`
      : b === undefined
        ? 'Loading…'
        : open === 0 && ticked === 0
          ? backlogOf(b).length === 0
            ? 'One thing at a time'
            : 'Nothing on today'
          : `${String(open)} on today · ${String(ticked)} done`
  return (
    <WidgetFrame
      family="glass"
      title={manifest.name}
      width={360}
      page={page ? 'wide' : undefined}
      subtitle={subtitle}
      actions={
        <StaleBadge
          updatedAt={b === undefined ? null : new Date(b.at)}
          staleAfterMs={30 * 60_000}
          offline={offline}
        />
      }
    >
      <div ref={watch} data-todo-body="" data-cols={cols} style={{ minWidth: 0 }}>
        {b === undefined ? (
          <p style={muted}>{q.isError ? COMPACT_STATE_TEXT.failing : 'Loading…'}</p>
        ) : (
          <Body b={b} cols={cols} width={width} timeZone={owner?.timeZone} />
        )}
      </div>
    </WidgetFrame>
  )
}

/** The cards this portal draws in a slot window, by glance view id (manifest.ts). */
export const cards = { card: OverviewCard }
