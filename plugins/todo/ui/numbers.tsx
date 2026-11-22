// The numbers and the past: tiles for the tasks done (today, this week, all time) and still open,
// done per category as bars, and the list of past tasks, done and dropped, with a way to put one
// back. Both read todo.history (the tiles its counts, the list one kind of past task), again on
// every todo.updated. Counts only: nothing here is
// a score to lose, and a dropped task is a decision, never a failure.
import { useOwner, useQuery } from '@silas/sdk/react'
import { Button, Num, Stat } from '@silas/ui'
import { useState, type ReactElement } from 'react'
import { history, reopen, updated, type Area, type History, type PastTask } from '../contract.ts'
import { useChange } from './hooks.ts'
import { Tabs } from './list.tsx'
import { areaColor, areaName } from './palette.ts'
import { alertLine, ellipsis, heading, muted, plainList, quiet, square, stack } from './styles.ts'
import { durationWords } from './time.ts'

/** How many past tasks the body reads. */
const PAST = 60

/** The history: the counts, and the newest past tasks (of one kind when `status` is given). */
function useHistory(status?: 'done' | 'dropped') {
  return useQuery(history, status === undefined ? { limit: 1 } : { limit: PAST, status }, {
    refreshOn: [updated],
  })
}

/** Done per category: a bar each, longest first, against the biggest. */
function ByCategory({ h, areas }: { h: History; areas: readonly Area[] }): ReactElement | null {
  const rows = h.byArea.filter((a) => a.done > 0)
  const most = rows.reduce((n, a) => Math.max(n, a.done), 0)
  if (rows.length === 0) return null
  return (
    <section aria-label="Done by category" style={stack(6)}>
      <h3 style={heading}>Done by category</h3>
      <ul style={{ ...plainList, ...stack(5) }}>
        {rows.map((a) => (
          <li
            key={a.areaId ?? 'none'}
            data-tally={a.areaId ?? ''}
            style={{
              display: 'grid',
              gridTemplateColumns: '8px minmax(0, 96px) minmax(24px, 1fr) auto',
              columnGap: 8,
              alignItems: 'center',
              fontSize: 12,
            }}
          >
            <span aria-hidden style={square(areaColor(areas, a.areaId))} />
            <span style={{ ...ellipsis, color: 'var(--wb-text-secondary)' }}>
              {areaName(areas, a.areaId)}
            </span>
            <span
              aria-hidden
              style={{ height: 6, borderRadius: 3, background: 'var(--wb-track)', minWidth: 0 }}
            >
              <span
                style={{
                  display: 'block',
                  height: '100%',
                  width: `${String(Math.max(4, Math.round((a.done / most) * 100)))}%`,
                  borderRadius: 3,
                  background: 'var(--wb-text-muted)',
                }}
              />
            </span>
            <Num>{a.done}</Num>
          </li>
        ))}
      </ul>
    </section>
  )
}

/**
 * The numbers. Wide: four tiles and the categories. Narrow: one line of them, and "Numbers" to
 * open the tiles under it.
 */
export function Numbers({ areas, wide }: { areas: readonly Area[]; wide: boolean }): ReactElement {
  const q = useHistory()
  const [open, setOpen] = useState(false)
  const h = q.data
  if (h === undefined) {
    return (
      <section aria-label="Numbers">
        <p style={muted}>{q.isError ? 'The numbers did not load.' : 'Counting…'}</p>
      </section>
    )
  }
  const t = h.totals
  const shown = wide || open
  return (
    <section aria-label="Numbers" data-numbers="" style={stack(10)}>
      {!wide && (
        <p
          data-strip=""
          style={{ ...muted, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}
        >
          <span>
            <Num>{t.doneToday}</Num> done today
          </span>
          <span>
            <Num>{t.doneWeek}</Num> this week
          </span>
          <Button
            style={{ ...quiet, marginLeft: 'auto' }}
            aria-expanded={open}
            onClick={() => {
              setOpen(!open)
            }}
          >
            {open ? 'Less' : 'Numbers ›'}
          </Button>
        </p>
      )}
      {shown && (
        <>
          <div
            data-panels=""
            style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 }}
          >
            <Stat label="Done today" value={t.doneToday} />
            <Stat label="Done this week" value={t.doneWeek} sub="last 7 days" />
            <Stat label="Done all time" value={t.doneAll} sub={`${String(t.droppedAll)} dropped`} />
            <Stat label="Open now" value={t.open} />
          </div>
          <ByCategory h={h} areas={areas} />
        </>
      )}
    </section>
  )
}

/** One past task: its mark, title, category, the minutes its timers ran, its day, and "Put back". */
function PastRow(props: {
  t: PastTask
  areas: readonly Area[]
  timeZone: string | undefined
}): ReactElement {
  const { t, areas, timeZone } = props
  const back = useChange(reopen)
  const at = t.doneAt ?? t.droppedAt
  const day =
    at === null
      ? ''
      : new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone })
  return (
    <li
      data-past={t.id}
      style={{
        display: 'grid',
        gridTemplateColumns: '8px minmax(0, 1fr) auto auto',
        columnGap: 8,
        alignItems: 'center',
        minHeight: 28,
        borderBottom: '1px solid var(--wb-card-border)',
      }}
    >
      <span aria-hidden style={square(areaColor(areas, t.areaId))} />
      <span style={{ display: 'grid', minWidth: 0 }}>
        <span
          title={`${t.title} · ${areaName(areas, t.areaId)}`}
          style={{ ...ellipsis, fontSize: 13, color: 'var(--wb-text-secondary)' }}
        >
          {t.title}
        </span>
        {back.error !== null && (
          <span role="alert" style={{ ...alertLine, fontSize: 11 }}>
            {back.error.message}
          </span>
        )}
      </span>
      <span style={muted} data-past-when="">
        {t.spentMinutes > 0 && (
          <>
            <Num>{durationWords(t.spentMinutes)}</Num> ·{' '}
          </>
        )}
        <Num>{day}</Num>
      </span>
      <Button
        style={quiet}
        aria-label={`Put back: ${t.title}`}
        disabled={back.isPending}
        onClick={() => {
          back.mutate({ id: t.id })
        }}
      >
        Put back
      </Button>
    </li>
  )
}

/** The past tasks: Done and Dropped tabs, newest first. */
export function PastTasks({ areas }: { areas: readonly Area[] }): ReactElement {
  const owner = useOwner()
  const [tab, setTab] = useState<'done' | 'dropped'>('done')
  const q = useHistory(tab)
  const h = q.data
  if (h === undefined) {
    return <p style={muted}>{q.isError ? 'The past tasks did not load.' : 'Loading…'}</p>
  }
  const rows = h.tasks
  const total = tab === 'done' ? h.totals.doneAll : h.totals.droppedAll
  return (
    <div style={stack(8)} data-past-tasks="">
      <Tabs
        label="Which past tasks"
        value={tab}
        options={[
          { value: 'done', label: `Done (${String(h.totals.doneAll)})` },
          { value: 'dropped', label: `Dropped (${String(h.totals.droppedAll)})` },
        ]}
        onChange={setTab}
      />
      {rows.length === 0 ? (
        <p style={muted}>
          {tab === 'done' ? 'Nothing done yet. It shows here once it is.' : 'Nothing dropped.'}
        </p>
      ) : (
        <ul style={plainList}>
          {rows.map((t) => (
            <PastRow key={t.id} t={t} areas={areas} timeZone={owner?.timeZone} />
          ))}
        </ul>
      )}
      {total > rows.length && (
        <p style={muted}>
          The newest <Num>{rows.length}</Num> of <Num>{total}</Num>. Silas can read the rest.
        </p>
      )}
    </div>
  )
}
