// Meal's widget: one pane with two tabs. Today is the day's checklist: a strip of the week (tap a
// day to see or fix it), the training split, a card per meal (drag a food onto another meal to
// move it) and the pins due. History is the last four weeks from meal.recent. The ⋯ menu holds
// End day, the coach's PDF and Clear this week; the box at the bottom asks or changes the plan.
import { useAction, useConnection, useQuery } from '@silas/sdk/react'
import { StaleBadge, WidgetFrame } from '@silas/ui'
import { useRef, useState, type CSSProperties, type DragEvent, type ReactNode } from 'react'
import {
  ask,
  clearWeek,
  dashboard,
  DAYS,
  editPlan,
  endDay,
  importPdf,
  move,
  recent,
  split,
  toggle,
  updated,
  type Dashboard,
  type Day,
  type Recent,
} from '../contract.ts'

const WIDTH = 340
const GOOD = 'var(--wb-tone-good-to)'
const WARN = 'var(--wb-tone-warn-to)'
const BAD = 'var(--wb-tone-bad-to)'
const PRIMARY = 'var(--wb-control-primary)'
const FAINT = 'rgb(255 255 255 / 0.12)'

const muted: CSSProperties = { color: 'var(--wb-text-muted)' }
const label: CSSProperties = { ...muted, fontSize: 11, letterSpacing: 0.3 }
const card: CSSProperties = {
  background: 'rgb(255 255 255 / 0.07)',
  borderRadius: 14,
  padding: '10px 12px',
  marginTop: 8,
  fontSize: 13,
}
const plain: CSSProperties = { all: 'unset', cursor: 'pointer', boxSizing: 'border-box' }
const pill = (bg: string, color = 'var(--wb-text)'): CSSProperties => ({
  ...plain,
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  padding: '4px 10px',
  borderRadius: 999,
  fontSize: 12,
  background: bg,
  color,
})
const input: CSSProperties = {
  flex: 1,
  minWidth: 0,
  padding: '7px 10px',
  borderRadius: 10,
  border: '1px solid var(--wb-control-border)',
  background: 'var(--wb-track)',
  color: 'var(--wb-text)',
  font: 'inherit',
  fontSize: 12,
}

/** "Friday, Nov 6" for a YYYY-MM-DD date (counted in UTC, as the server counts days). */
const longDate = (date: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  })

/** "Oats (1 cup)" → name and amount; an item with no amount in brackets is all name. */
function splitItem(text: string): { name: string; amount: string | null } {
  const m = /^(.*?)\s*\(([^()]*)\)\s*$/.exec(text)
  return m?.[1] === undefined || m[1] === ''
    ? { name: text, amount: null }
    : { name: m[1], amount: m[2] ?? null }
}

/** The non-optional items due on a day, and how many are done. */
function countOn(data: Dashboard, day: Day) {
  let due = 0
  let done = 0
  for (const g of data.groups) {
    for (const r of g.rows) {
      const c = r.cells.find((x) => x.day === day)
      if (c?.due !== true || r.optional) continue
      due++
      if (c.done) done++
    }
  }
  return { due, done }
}

export default function Widget() {
  const query = useQuery(dashboard, {}, { refreshOn: [updated] })
  const offline = useConnection() === 'offline'
  const [tab, setTab] = useState<'today' | 'history'>('today')
  const [menu, setMenu] = useState(false)
  const data = query.data
  return (
    <WidgetFrame
      family="glass"
      title="Meals"
      subtitle={data === undefined ? undefined : longDate(data.date)}
      width={WIDTH}
      actions={
        <>
          {data !== undefined && (
            <span
              title="Perfect days in a row (everything checked, optional items skipped)"
              style={pill(
                data.streak > 0 ? 'rgb(255 159 10 / 0.22)' : 'rgb(255 255 255 / 0.09)',
                data.streak > 0 ? WARN : 'var(--wb-text)',
              )}
            >
              🔥 {data.streak} {data.streak === 1 ? 'day' : 'days'}
            </span>
          )}
          <StaleBadge
            updatedAt={data === undefined ? null : new Date(data.updatedAt)}
            staleAfterMs={30 * 60_000}
            offline={offline}
          />
          {data !== undefined && (
            <button
              type="button"
              aria-label="More"
              aria-expanded={menu}
              onClick={() => {
                setMenu(!menu)
              }}
              style={{ ...plain, padding: '0 4px', fontSize: 18, lineHeight: 1, ...muted }}
            >
              ⋯
            </button>
          )}
        </>
      }
    >
      {query.error !== null && <p role="alert">{query.error.message}</p>}
      {data !== undefined && (
        <>
          {menu && <Menu data={data} />}
          <div
            role="tablist"
            aria-label="Meal views"
            style={{
              display: 'flex',
              gap: 2,
              padding: 3,
              borderRadius: 12,
              background: 'rgb(0 0 0 / 0.3)',
            }}
          >
            {(['today', 'history'] as const).map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={tab === t}
                onClick={() => {
                  setTab(t)
                }}
                style={{
                  ...plain,
                  flex: 1,
                  textAlign: 'center',
                  padding: '6px 0',
                  borderRadius: 9,
                  fontSize: 12,
                  background: tab === t ? 'rgb(255 255 255 / 0.16)' : 'transparent',
                  color: tab === t ? 'var(--wb-text)' : 'var(--wb-text-muted)',
                }}
              >
                {t === 'today' ? 'Today' : 'History'}
              </button>
            ))}
          </div>
          {/* Keyed by the day in progress, so a new day starts on itself. */}
          {tab === 'today' ? <Today key={data.cur} data={data} /> : <History />}
          <AiBox data={data} />
        </>
      )}
    </WidgetFrame>
  )
}

function Menu({ data }: { data: Dashboard }) {
  const end = useAction(endDay, { invalidates: [dashboard, recent] })
  const clear = useAction(clearWeek, { invalidates: [dashboard, recent] })
  const [armed, setArmed] = useState(false)
  const error = end.error ?? clear.error
  return (
    <div
      style={{ ...card, marginTop: 0, marginBottom: 10, display: 'flex', flexWrap: 'wrap', gap: 6 }}
    >
      <button
        type="button"
        title="Log today now and move on to tomorrow"
        disabled={end.isPending}
        onClick={() => {
          end.mutate({})
        }}
        style={pill('rgb(255 255 255 / 0.1)')}
      >
        End {data.cur}
      </button>
      <ImportPdf />
      <button
        type="button"
        disabled={clear.isPending}
        onBlur={() => {
          setArmed(false)
        }}
        onClick={() => {
          if (!armed) {
            setArmed(true)
            return
          }
          setArmed(false)
          clear.mutate({})
        }}
        style={pill('rgb(255 69 58 / 0.14)', BAD)}
      >
        {armed ? 'Tap again to clear' : 'Clear this week'}
      </button>
      {error !== null && (
        <p role="alert" style={{ ...label, color: WARN, margin: '4px 2px 0', width: '100%' }}>
          {error.message}
        </p>
      )}
    </div>
  )
}

function Today({ data }: { data: Dashboard }) {
  const [day, setDay] = useState<Day>(data.cur)
  const tick = useAction(toggle, { invalidates: [dashboard] })
  const chip = useAction(split, { invalidates: [dashboard] })
  const moving = useAction(move, { invalidates: [dashboard] })
  const error = tick.error ?? chip.error ?? moving.error
  const curAt = DAYS.indexOf(data.cur)
  const { due, done } = countOn(data, day)
  const flip = (id: string, was: boolean) => {
    tick.mutate({ day, id, done: !was })
  }
  const pins = data.groups.find((g) => g.pins)
  const duePins = (pins?.rows ?? []).flatMap((r) => {
    const c = r.cells.find((x) => x.day === day)
    return c?.due === true ? [{ row: r, done: c.done }] : []
  })
  return (
    <>
      <div
        role="group"
        aria-label="This week"
        style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 4, marginTop: 12 }}
      >
        {DAYS.map((d, i) => {
          const n = countOn(data, d)
          const fill =
            n.due > 0 && n.done === n.due
              ? GOOD
              : n.done > 0
                ? WARN
                : i > curAt
                  ? 'transparent'
                  : FAINT
          return (
            <button
              key={d}
              type="button"
              aria-label={`${d}: ${String(n.done)} of ${String(n.due)}`}
              aria-pressed={d === day}
              onClick={() => {
                setDay(d)
              }}
              style={{ ...plain, textAlign: 'center', padding: '2px 0' }}
            >
              <div
                style={{
                  fontSize: 11,
                  color: d === day ? PRIMARY : 'var(--wb-text-muted)',
                  fontWeight: d === day ? 600 : 400,
                }}
              >
                {d.slice(0, 1)}
              </div>
              <div
                style={{
                  height: 4,
                  borderRadius: 2,
                  marginTop: 4,
                  background: FAINT,
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    height: '100%',
                    width: n.due === 0 ? 0 : `${String(Math.round((n.done / n.due) * 100))}%`,
                    background: d === data.cur && n.done < n.due ? PRIMARY : fill,
                  }}
                />
              </div>
            </button>
          )
        })}
      </div>

      <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, marginTop: 12 }}>
        <span style={{ fontSize: 22, fontWeight: 600 }}>{done}</span>
        <span style={muted}>
          of {due} {day === data.cur ? 'today' : `on ${day}`}
        </span>
        {day !== data.cur && (
          <button
            type="button"
            onClick={() => {
              setDay(data.cur)
            }}
            style={{ ...plain, marginLeft: 'auto', fontSize: 11, color: PRIMARY }}
          >
            Back to today
          </button>
        )}
      </div>

      {data.split.length > 0 && (
        <div
          style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 5, marginTop: 8 }}
        >
          <span style={{ ...label, marginRight: 2 }}>Training</span>
          {data.split.map((s) => (
            <button
              key={s.name}
              type="button"
              aria-pressed={s.on}
              onClick={() => {
                chip.mutate({ name: s.name })
              }}
              style={pill(
                s.on ? 'rgb(255 255 255 / 0.85)' : 'rgb(255 255 255 / 0.1)',
                s.on ? '#1a1a1e' : 'var(--wb-text)',
              )}
            >
              {s.name}
            </button>
          ))}
          <button
            type="button"
            aria-label="Reset the split"
            onClick={() => {
              chip.mutate({ reset: true })
            }}
            style={{ ...plain, fontSize: 11, ...muted, marginLeft: 2 }}
          >
            reset
          </button>
        </div>
      )}

      {data.groups
        .filter((g) => !g.pins)
        .map((g) => (
          <MealCard
            key={g.name}
            name={g.name}
            day={day}
            rows={g.rows}
            onTick={flip}
            onDrop={(id) => {
              moving.mutate({ id, to: g.name })
            }}
          />
        ))}

      {duePins.length > 0 && (
        <section aria-label="Pins" style={{ marginTop: 12 }}>
          <div style={{ ...label, marginBottom: 6 }}>Supplements</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {duePins.map(({ row, done: on }) => (
              <button
                key={row.id}
                type="button"
                aria-label={`${row.text} on ${day}`}
                aria-pressed={on}
                onClick={() => {
                  flip(row.id, on)
                }}
                style={pill(
                  on ? 'rgb(123 224 138 / 0.2)' : 'rgb(255 255 255 / 0.1)',
                  on ? GOOD : 'var(--wb-text)',
                )}
              >
                {on && '✓'} {splitItem(row.text).name}
              </button>
            ))}
          </div>
        </section>
      )}

      {error !== null && (
        <p role="alert" style={{ ...label, color: WARN, margin: '8px 2px 0' }}>
          {error.message}
        </p>
      )}
    </>
  )
}

function MealCard(props: {
  name: string
  day: Day
  rows: Dashboard['groups'][number]['rows']
  onTick: (id: string, was: boolean) => void
  onDrop: (id: string) => void
}) {
  const [open, setOpen] = useState<boolean | null>(null)
  const [over, setOver] = useState(false)
  const items = props.rows.flatMap((r) => {
    const c = r.cells.find((x) => x.day === props.day)
    return c?.due === true ? [{ row: r, done: c.done }] : []
  })
  const done = items.filter((i) => i.done).length
  const complete = items.length > 0 && done === items.length
  // Open unless every item is done, until the owner folds or opens it.
  const shown = open ?? !complete
  const drop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault()
    setOver(false)
    const id = e.dataTransfer.getData('text/plain')
    if (id !== '') props.onDrop(id)
  }
  return (
    <section
      aria-label={props.name}
      onDragOver={(e) => {
        e.preventDefault()
        setOver(true)
      }}
      onDragLeave={() => {
        setOver(false)
      }}
      onDrop={drop}
      style={{
        ...card,
        outline: over ? `1px solid ${PRIMARY}` : 'none',
      }}
    >
      <button
        type="button"
        aria-expanded={shown}
        onClick={() => {
          setOpen(!shown)
        }}
        style={{ ...plain, display: 'flex', alignItems: 'center', gap: 10, width: '100%' }}
      >
        {complete && !shown && <Circle on />}
        <span style={{ flex: 1, fontWeight: 600 }}>{props.name}</span>
        <span style={muted}>
          {done}/{items.length}
        </span>
        <span aria-hidden="true" style={{ ...muted, fontSize: 10 }}>
          {shown ? '▴' : '▾'}
        </span>
      </button>
      {shown &&
        items.map(({ row, done: on }) => {
          const { name, amount } = splitItem(row.text)
          return (
            <div
              key={row.id}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData('text/plain', row.id)
              }}
              title="Drag to another meal"
            >
              <button
                type="button"
                aria-label={`${row.text} on ${props.day}`}
                aria-pressed={on}
                onClick={() => {
                  props.onTick(row.id, on)
                }}
                style={{
                  ...plain,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  width: '100%',
                  padding: '5px 0',
                }}
              >
                <Circle on={on} />
                <span
                  style={{
                    flex: 1,
                    color: on ? 'var(--wb-text-muted)' : 'var(--wb-text)',
                    textDecoration: on ? 'line-through' : 'none',
                  }}
                >
                  {name}
                </span>
                {amount !== null && <span style={{ ...muted, fontSize: 12 }}>{amount}</span>}
              </button>
            </div>
          )
        })}
    </section>
  )
}

function Circle({ on = false }: { on?: boolean }) {
  return (
    <span
      aria-hidden="true"
      style={{
        width: 18,
        height: 18,
        flex: 'none',
        borderRadius: '50%',
        boxSizing: 'border-box',
        border: `1.5px solid ${on ? GOOD : 'rgb(255 255 255 / 0.35)'}`,
        background: on ? GOOD : 'transparent',
        color: '#123d1c',
        fontSize: 11,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {on ? '✓' : ''}
    </span>
  )
}

const CELL: Record<Recent['days'][number]['state'], CSSProperties> = {
  perfect: { background: 'var(--wb-tone-good)' },
  partial: { background: 'rgb(255 159 10 / 0.55)' },
  missed: { background: 'rgb(255 69 58 / 0.45)' },
  untracked: { border: '1px dashed rgb(255 255 255 / 0.22)' },
  today: { border: `2px solid ${PRIMARY}` },
  future: { background: 'rgb(255 255 255 / 0.05)' },
}

const STATE_WORDS: Record<Recent['days'][number]['state'], string> = {
  perfect: 'perfect',
  partial: 'partly done',
  missed: 'nothing ticked',
  untracked: 'not tracked',
  today: 'today',
  future: 'to come',
}

function History() {
  const query = useQuery(recent, {}, { refreshOn: [updated] })
  const r = query.data
  if (query.error !== null) return <p role="alert">{query.error.message}</p>
  if (r === undefined) return <p style={{ ...muted, marginTop: 12 }}>Loading…</p>
  const logged = r.days.some((d) => d.done !== null && d.state !== 'today')
  return (
    <div role="tabpanel" aria-label="History">
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(7, 1fr)',
          gap: 5,
          marginTop: 12,
          textAlign: 'center',
        }}
      >
        {DAYS.map((d) => (
          <div key={d} style={label}>
            {d.slice(0, 1)}
          </div>
        ))}
        {r.days.map((d) => (
          <div
            key={d.date}
            role="img"
            aria-label={`${d.date}: ${STATE_WORDS[d.state]}${d.due === null ? '' : `, ${String(d.done)} of ${String(d.due)}`}`}
            title={`${d.day} ${d.date.slice(5)}: ${STATE_WORDS[d.state]}`}
            style={{ aspectRatio: '1', borderRadius: 6, boxSizing: 'border-box', ...CELL[d.state] }}
          />
        ))}
      </div>
      <div style={{ display: 'flex', gap: 10, marginTop: 8, ...label }}>
        <Key style={CELL.perfect}>perfect</Key>
        <Key style={CELL.partial}>partial</Key>
        <Key style={CELL.untracked}>not tracked</Key>
      </div>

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
              marginTop: 12,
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
                <div key={m.item} style={{ display: 'flex', padding: '3px 0' }}>
                  <span style={{ flex: 1 }}>{m.item}</span>
                  <span style={muted}>
                    {m.missed} {m.missed === 1 ? 'day' : 'days'}
                  </span>
                </div>
              ))}
            </div>
          )}
          <div style={card} aria-label="Lately">
            {r.lately.map((d) => (
              <div key={d.date} style={{ display: 'flex', gap: 10, padding: '4px 0' }}>
                <span style={{ ...muted, width: 52, flex: 'none' }}>
                  {d.day} {Number(d.date.slice(8))}
                </span>
                <span
                  style={{
                    flex: 1,
                    minWidth: 0,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {d.done}/{d.due}
                  {d.missed.length > 0 &&
                    ` · ${d.missed.map((x) => splitItem(x.replace(/^[^:]*:\s*/, '')).name).join(', ')}`}
                </span>
                {d.perfect && <span style={{ color: GOOD }}>✓</span>}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

function Key({ style, children }: { style: CSSProperties; children: ReactNode }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
      <span style={{ width: 8, height: 8, borderRadius: 2, boxSizing: 'border-box', ...style }} />
      {children}
    </span>
  )
}

function Tile({ name, value }: { name: string; value: string }) {
  return (
    <div style={{ ...card, marginTop: 0, padding: '8px 10px' }}>
      <div style={label}>{name}</div>
      <div style={{ fontSize: 18, fontWeight: 600 }}>{value}</div>
    </div>
  )
}

/** One box for both: ask about the results, or change the plan. */
function AiBox({ data }: { data: Dashboard }) {
  const change = useAction(editPlan, { invalidates: [dashboard] })
  const question = useAction(ask)
  const [text, setText] = useState('')
  const [reply, setReply] = useState<string | null>(null)
  const busy = change.isPending || question.isPending || data.editing
  const go = (kind: 'ask' | 'change') => {
    const t = text.trim()
    if (t === '' || busy) return
    setReply(null)
    const done = (out: string) => {
      setReply(out)
      if (kind === 'change') setText('')
    }
    const failed = (err: Error) => {
      setReply(`Couldn't ${kind === 'ask' ? 'answer' : 'update'}: ${err.message}`)
    }
    if (kind === 'ask') {
      question.mutate(
        { question: t },
        {
          onSuccess: (o) => {
            done(o.answer)
          },
          onError: failed,
        },
      )
    } else {
      change.mutate(
        { change: t },
        {
          onSuccess: (o) => {
            done(o.result)
          },
          onError: failed,
        },
      )
    }
  }
  return (
    <div style={{ marginTop: 14 }}>
      <form
        style={{ display: 'flex', gap: 6 }}
        onSubmit={(e) => {
          e.preventDefault()
          go(text.trim().endsWith('?') ? 'ask' : 'change')
        }}
      >
        <input
          aria-label="Change the plan or ask"
          placeholder="✨ Change the plan or ask a question"
          value={text}
          maxLength={1000}
          onChange={(e) => {
            setText(e.currentTarget.value)
          }}
          style={input}
        />
        {text.trim() !== '' && (
          <>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                go('ask')
              }}
              style={pill('rgb(255 255 255 / 0.12)')}
            >
              Ask
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                go('change')
              }}
              style={pill(PRIMARY, 'var(--wb-control-primary-text)')}
            >
              Change
            </button>
          </>
        )}
      </form>
      {(busy || reply !== null) && (
        <p
          style={{
            fontSize: 12,
            whiteSpace: 'pre-wrap',
            margin: '8px 2px 0',
            maxHeight: 260,
            overflowY: 'auto',
            color: 'var(--wb-text-secondary)',
          }}
        >
          {busy ? 'Thinking…' : reply}
        </p>
      )}
    </div>
  )
}

/** The coach's PDF goes to Claude, and becomes the plan. */
function ImportPdf() {
  const file = useRef<HTMLInputElement>(null)
  const run = useAction(importPdf, { invalidates: [dashboard] })
  const [text, setText] = useState('New plan PDF')
  const pick = (f: File) => {
    setText('Reading plan…')
    const reader = new FileReader()
    reader.onload = () => {
      const url = typeof reader.result === 'string' ? reader.result : ''
      run.mutate(
        { pdf: url.slice(url.indexOf(',') + 1) },
        {
          onSuccess: () => {
            setText('New plan loaded ✓')
          },
          onError: () => {
            setText('Import failed, tap to retry')
          },
        },
      )
    }
    reader.onerror = () => {
      setText('Import failed, tap to retry')
    }
    reader.readAsDataURL(f)
  }
  return (
    <>
      <button
        type="button"
        disabled={run.isPending}
        onClick={() => file.current?.click()}
        style={pill('rgb(255 255 255 / 0.1)')}
      >
        {text}
      </button>
      <input
        ref={file}
        type="file"
        accept="application/pdf"
        aria-label="Plan PDF"
        hidden
        onChange={(e) => {
          const f = e.currentTarget.files?.[0]
          if (f !== undefined) pick(f)
          e.currentTarget.value = ''
        }}
      />
    </>
  )
}
