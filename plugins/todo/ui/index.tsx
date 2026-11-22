// To-do's widget (#943): a list first, with a timer for the one task in hand. It reads todo.board
// (again on every todo.updated) and lays the same parts out for its width, adding always first.
// Narrow (a ~360 px body): add a task, the timer card, the tasks by category, the shopping list
// (its own read, never tasks), the numbers in one line, what the list review found and one finding
// (two lines between them), then folds for the past tasks, the categories and photo to list. From
// 520 px (the console's pane) two columns: adding, the timer and the numbers; then the list, the
// shopping list and the folds. On the portal's page three: the same two, then patterns and the
// categories.
// The console card is `cards.card` (ui/card.tsx).
import { useConnection, useOwner } from '@silas/sdk/react'
import { COMPACT_STATE_TEXT, Num, StaleBadge, useWidgetPage, WidgetFrame } from '@silas/ui'
import type { CSSProperties, ReactNode } from 'react'
import type { Board } from '../contract.ts'
import { manifest } from '../manifest.ts'
import { AreasPanel } from './areas.tsx'
import { TimerCard } from './card.tsx'
import { useBoard, useWidth } from './hooks.ts'
import { AddTask, Fold, listed, StuckShelf, stuckOf, TaskList } from './list.tsx'
import { NowCard, Today } from './now.tsx'
import { Numbers, PastTasks } from './numbers.tsx'
import { FindingCard, ListReview, PatternsPanel } from './patterns.tsx'
import { PhotoPanel } from './photo.tsx'
import { ShoppingSection } from './shopping.tsx'
import { heading, muted, stack } from './styles.ts'
import { timeOfDay } from './time.ts'

/** Two columns from this body width (the console's pane is 656). */
const TWO_FROM = 520
/** The page drops to two columns below this. */
const THREE_FROM = 760

/** A titled part of a wider layout's column. */
function Part(props: { title: string; count?: number; children: ReactNode }) {
  return (
    <section aria-label={props.title} style={stack(8)}>
      <h2 style={heading}>
        <span>{props.title}</span>
        {props.count !== undefined && <Num>{props.count}</Num>}
      </h2>
      {props.children}
    </section>
  )
}

function Body({ b, cols, timeZone }: { b: Board; cols: 1 | 2 | 3; timeZone: string | undefined }) {
  const stuck = stuckOf(b).length
  const adding = <AddTask b={b} />
  const now = <NowCard b={b} wide={cols > 1} ring={cols === 3} timeZone={timeZone} />
  const finding =
    b.finding === null ? null : <FindingCard finding={b.finding} areas={b.areas} tasks={b.tasks} />
  // Under the numbers: what the list review found. Two lines of findings at most in the body, so
  // one when the board's own finding shows beside it.
  const review = (most: number) => (
    <ListReview areas={b.areas} tasks={b.tasks} muted={b.settings.muted} day={b.day} most={most} />
  )
  const tasks = (
    <Part title="Tasks" count={listed(b).length}>
      <TaskList b={b} />
    </Part>
  )
  const shelf = stuck > 0 && (
    <Part title="Stuck" count={stuck}>
      <StuckShelf b={b} />
    </Part>
  )
  // The shopping list: its own read, never tasks (#980).
  const shop = <ShoppingSection />
  const past = <Fold label="Done and dropped">{() => <PastTasks areas={b.areas} />}</Fold>
  const categories = (
    <Fold label="Categories" count={b.areas.length}>
      {() => <AreasPanel areas={b.areas} />}
    </Fold>
  )
  const photo = (
    <Fold label="Photo to list">{(close) => <PhotoPanel areas={b.areas} onDone={close} />}</Fold>
  )

  if (cols === 1)
    return (
      <div style={stack(16)} data-col="only">
        {adding}
        {now}
        {tasks}
        {shelf}
        {shop}
        <Numbers areas={b.areas} wide={false} />
        {review(finding === null ? 2 : 1)}
        {finding}
        <div style={stack(0)}>
          {past}
          {categories}
          {photo}
        </div>
      </div>
    )

  const columns: CSSProperties = {
    display: 'grid',
    gridTemplateColumns:
      cols === 3
        ? 'minmax(0, 1.15fr) minmax(0, 1fr) minmax(0, 1fr)'
        : 'minmax(0, 1fr) minmax(0, 1fr)',
    gap: cols === 3 ? 28 : 20,
    alignItems: 'start',
    minWidth: 0,
  }
  if (cols === 2)
    return (
      <div style={columns}>
        <div style={stack(16)} data-col="timer">
          {adding}
          {now}
          <Numbers areas={b.areas} wide />
          {review(finding === null ? 2 : 1)}
          {finding}
        </div>
        <div style={stack(18)} data-col="list">
          {tasks}
          {shelf}
          {shop}
          <div style={stack(0)}>
            {past}
            {categories}
            {photo}
          </div>
        </div>
      </div>
    )
  return (
    <div style={columns}>
      <div style={stack(16)} data-col="timer">
        {adding}
        {now}
        <Numbers areas={b.areas} wide />
        {review(2)}
        <Today b={b} />
      </div>
      <div style={stack(18)} data-col="list">
        {tasks}
        {shelf}
        {shop}
        {past}
      </div>
      <div style={stack(18)} data-col="patterns">
        <Part title="Patterns">
          <PatternsPanel areas={b.areas} />
        </Part>
        <Part title="Categories">
          <AreasPanel areas={b.areas} />
        </Part>
        {photo}
      </div>
    </div>
  )
}

export default function Widget() {
  const q = useBoard()
  const offline = useConnection() === 'offline'
  const owner = useOwner()
  const { page } = useWidgetPage()
  const [width, watch] = useWidth()
  // The page is wide whatever it measures (an unmeasured body is 0); the rest goes by its width.
  const cols: 1 | 2 | 3 = page
    ? width === 0 || width >= THREE_FROM
      ? 3
      : 2
    : width >= TWO_FROM
      ? 2
      : 1
  const b = q.data
  const s = b?.running ?? null
  const open = b === undefined ? 0 : listed(b).length + stuckOf(b).length
  const subtitle =
    s !== null
      ? s.untimed
        ? `Timer since ${timeOfDay(s.startedAt, owner?.timeZone)}`
        : `${s.kind === 'break' ? 'Break' : 'Timer'} until ${timeOfDay(s.endsAt, owner?.timeZone)}`
      : b === undefined
        ? 'Loading…'
        : open === 0 && b.today.done === 0
          ? 'One thing at a time'
          : `${String(open)} open · ${String(b.today.done)} done today`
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
          <Body b={b} cols={cols} timeZone={owner?.timeZone} />
        )}
      </div>
    </WidgetFrame>
  )
}

/** The cards this portal draws in a slot window, by glance view id (manifest.ts). */
export const cards = { card: TimerCard }
