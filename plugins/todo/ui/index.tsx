// To-do's widget (#943): one task at a time on a timer. It reads todo.board (again on every
// todo.updated) and lays the same parts out for its width. Narrow (a ~360 px body), most important
// first: the Now card, up next, quick add, today's trail, one finding, then folds for all tasks,
// the Stuck shelf, photo to list and the areas. From 520 px (the console's pane) two columns: the
// timer side and the list. On the portal's page three: the timer side with a ring, the list and
// the Stuck shelf, then patterns and the areas. The console card is `cards.card` (ui/card.tsx).
import { useConnection, useOwner } from '@silas/sdk/react'
import { COMPACT_STATE_TEXT, Num, StaleBadge, useWidgetPage, WidgetFrame } from '@silas/ui'
import type { CSSProperties, ReactNode } from 'react'
import type { Board } from '../contract.ts'
import { manifest } from '../manifest.ts'
import { AreasPanel } from './areas.tsx'
import { TimerCard } from './card.tsx'
import { useBoard, useWidth } from './hooks.ts'
import { Fold, listed, QuickAdd, StuckShelf, stuckOf, TaskList } from './list.tsx'
import { NowCard, Today, UpNext } from './now.tsx'
import { FindingCard, PatternsPanel } from './patterns.tsx'
import { PhotoPanel } from './photo.tsx'
import { heading, muted, stack } from './styles.ts'
import { blocksWord, durationWords, timeOfDay, workBlocks } from './time.ts'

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
  const finding =
    b.finding === null ? null : <FindingCard finding={b.finding} areas={b.areas} tasks={b.tasks} />
  const photo = (
    <Fold label="Photo to list">{(close) => <PhotoPanel areas={b.areas} onDone={close} />}</Fold>
  )
  const now = <NowCard b={b} wide={cols > 1} ring={cols === 3} timeZone={timeZone} />

  if (cols === 1)
    return (
      <div style={stack(16)} data-col="only">
        {now}
        <UpNext b={b} count={1} />
        <QuickAdd b={b} />
        <Today b={b} />
        {finding}
        <div style={stack(0)}>
          <Fold label="All tasks" count={listed(b).length}>
            {() => <TaskList b={b} grouped={false} />}
          </Fold>
          {stuck > 0 && (
            <Fold label="Stuck" count={stuck}>
              {() => <StuckShelf b={b} />}
            </Fold>
          )}
          {photo}
          <Fold label="Areas" count={b.areas.length}>
            {() => <AreasPanel areas={b.areas} />}
          </Fold>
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
  const tasks = (
    <Part title="Tasks" count={listed(b).length}>
      <TaskList b={b} grouped />
    </Part>
  )
  const shelf = stuck > 0 && (
    <Part title="Stuck" count={stuck}>
      <StuckShelf b={b} />
    </Part>
  )
  if (cols === 2)
    return (
      <div style={columns}>
        <div style={stack(16)} data-col="timer">
          {now}
          <UpNext b={b} count={2} />
          <QuickAdd b={b} />
          <Today b={b} />
          {finding}
          {photo}
        </div>
        <div style={stack(18)} data-col="list">
          {tasks}
          {shelf}
          <Fold label="Areas" count={b.areas.length}>
            {() => <AreasPanel areas={b.areas} />}
          </Fold>
        </div>
      </div>
    )
  return (
    <div style={columns}>
      <div style={stack(16)} data-col="timer">
        {now}
        <UpNext b={b} count={2} />
        <Today b={b} />
        <QuickAdd b={b} />
        {photo}
      </div>
      <div style={stack(18)} data-col="list">
        {tasks}
        {shelf}
      </div>
      <div style={stack(18)} data-col="patterns">
        <Part title="Patterns">
          <PatternsPanel areas={b.areas} />
        </Part>
        <Part title="Areas">
          <AreasPanel areas={b.areas} />
        </Part>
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
  const work = b === undefined ? 0 : workBlocks(b.today.blocks).length
  const subtitle =
    s !== null
      ? `${s.kind === 'break' ? 'Break' : 'Block'} until ${timeOfDay(s.endsAt, owner?.timeZone)}`
      : b !== undefined && work > 0
        ? `${blocksWord(work)} · ${durationWords(b.today.focusMinutes)} today`
        : b === undefined
          ? 'Loading…'
          : 'One thing at a time'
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
