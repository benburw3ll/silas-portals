// To-do's widget (#1096, ADR-0055): an easy list of the day, with the Backlog beside it. It reads
// todo.board (again on every todo.updated), and todo.days for a day other than today. From the
// top: one add line, the timer strip while a timer runs, the categories as a strip of chips that
// narrows the lists (ui/areas.tsx), then the day (‹ and › step one day at a time) and the Backlog,
// two columns from 520 px (the console's pane is 656) and one below; a row drags between them
// (ui/drag.tsx). Under them, folded and one press away each: Shopping, one finding, the rooms with
// their photos, done and dropped, and last the numbers with today's blocks. On the portal's full
// page (#1098) the add line, the strip and the categories stay on top, the week takes the middle
// (ui/week.tsx: seven days side by side and the Backlog), and the same folds sit under it, with
// the patterns and notes. The console card is `cards.card` (ui/card.tsx).
import { useConnection, useOwner } from '@silas/sdk/react'
import { COMPACT_STATE_TEXT, StaleBadge, useWidgetPage, WidgetFrame } from '@silas/ui'
import { useState, type ReactNode } from 'react'
import type { Board, Finding } from '../contract.ts'
import { manifest } from '../manifest.ts'
import { AddLine } from './add.tsx'
import { CategoryStrip } from './areas.tsx'
import { OverviewCard } from './card.tsx'
import { BacklogColumn, DayColumn } from './day.tsx'
import { DragProvider } from './drag.tsx'
import { useBoard, useShopping, useWidth } from './hooks.ts'
import { AreaFilter, Fold } from './list.tsx'
import { TimerStrip, Trail } from './now.tsx'
import { Numbers, PastTasks } from './numbers.tsx'
import { FindingCard, PatternsPanel, useOneFinding } from './patterns.tsx'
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
  // The category the lists are narrowed to (the strip's pressed chip): the screen's only, and
  // gone with its category.
  const [chosen, setChosen] = useState<string | null>(null)
  const only = chosen !== null && b.areas.some((a) => a.id === chosen) ? chosen : null
  // What the day, the Backlog and the week draw: the board, with only that category's tasks.
  const shown = only === null ? b : { ...b, tasks: b.tasks.filter((t) => t.areaId === only) }
  const categories = <CategoryStrip areas={b.areas} only={only} onOnly={setChosen} />
  const dayCol = <DayColumn b={shown} day={day} onStep={setViewing} pointed={pointed} />
  const backlog = <BacklogColumn b={shown} pointed={pointed} />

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
  const past = <Fold label="Done and dropped">{() => <PastTasks areas={b.areas} />}</Fold>
  // On the full page only: the patterns, the notes and "What am I missing?".
  const patternsAndNotes = (
    <Fold label="Patterns and notes">{() => <PatternsPanel areas={b.areas} />}</Fold>
  )
  const folds = (
    <div style={stack(0)} data-folds="">
      {shopping}
      {noticed}
      {cols === 'week' && patternsAndNotes}
      <RoomsFold b={b} />
      {past}
      {numbers}
    </div>
  )

  const top: ReactNode = (
    <>
      {adding}
      {strip}
      {categories}
    </>
  )
  // The lists, inside the one drag (a row dragged to a day or the Backlog) and the one category.
  const lists = (inner: ReactNode) => (
    <DragProvider>
      <AreaFilter.Provider value={only}>{inner}</AreaFilter.Provider>
    </DragProvider>
  )
  if (cols === 1)
    return (
      <div style={stack(14)} data-col="only">
        {top}
        {lists(
          <>
            {dayCol}
            {backlog}
          </>,
        )}
        {folds}
      </div>
    )

  if (cols === 'week')
    return (
      <div style={stack(14)}>
        {top}
        {lists(
          <Week b={shown} from={from} onWeek={setWeek} pointed={pointed} width={props.width} />,
        )}
        {folds}
      </div>
    )

  return (
    <div style={stack(14)}>
      {top}
      {lists(
        <div
          style={{
            display: 'grid',
            // The day leads; the Backlog keeps room for its titles beside their starts.
            gridTemplateColumns: 'minmax(0, 1.15fr) minmax(0, 1fr)',
            gap: 20,
            // Both as tall as the taller one, so a task can be dropped under a short list.
            alignItems: 'stretch',
            minWidth: 0,
          }}
        >
          <div style={{ display: 'grid', minWidth: 0 }} data-col="day">
            {dayCol}
          </div>
          <div style={{ display: 'grid', minWidth: 0 }} data-col="backlog">
            {backlog}
          </div>
        </div>,
      )}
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
