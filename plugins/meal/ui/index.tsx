// Meal's widget, laid out as v0.1's (meal-widget.ps1): the streak, PDF import and Ask in the
// header; the training split as chips; the week as a grid, one row per food and pin, a tick per
// day it's due, with "End <day>"; drag a food onto another meal to move it; and the AI box that
// changes the plan. Widget windows can't open windows, so Ask opens inside the widget. In shadow
// mode v0.1 still owns the plan, so the controls are off and the footer shows the parity.
import type { CoreError } from '@widgetbutler/sdk/client'
import { useAction, useConnection, useQuery } from '@widgetbutler/sdk/react'
import { Button, StaleBadge, WidgetFrame } from '@widgetbutler/ui'
import { useRef, useState, type CSSProperties, type DragEvent } from 'react'
import {
  ask,
  dashboard,
  DAYS,
  editPlan,
  endDay,
  importPdf,
  move,
  split,
  toggle,
  updated,
  type Dashboard,
} from '../contract.ts'

const muted: CSSProperties = { color: 'var(--wb-text-muted)', fontSize: 11 }
const label: CSSProperties = { ...muted, fontWeight: 700, letterSpacing: 0.4 }
const gold = 'rgba(255,210,122,.25)'
const link: CSSProperties = {
  all: 'unset',
  cursor: 'pointer',
  fontSize: 11,
  fontWeight: 600,
  color: 'rgba(255,210,122,.8)',
}
const LABEL_W = 230
const CELL_W = 44

export default function Widget() {
  const query = useQuery(dashboard, {}, { refreshOn: [updated] })
  const offline = useConnection() === 'offline'
  const [asking, setAsking] = useState(false)
  const data = query.data
  return (
    <WidgetFrame
      family="glass"
      title="Meal plan & split"
      width={600}
      actions={
        <>
          {data !== undefined && <ImportPdf writable={data.mode === 'write'} />}
          <button
            type="button"
            style={link}
            onClick={() => {
              setAsking(!asking)
            }}
          >
            Ask AI
          </button>
          {data !== undefined && (
            <span
              title="Perfect days in a row (everything checked, optional items skipped)"
              style={{
                padding: '3px 10px',
                borderRadius: 10,
                fontSize: 12,
                fontWeight: 700,
                background: data.streak > 0 ? 'rgba(255,159,67,.25)' : 'rgba(255,255,255,.09)',
              }}
            >
              🔥 {data.streak} day streak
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
      {query.error !== null && <p role="alert">{query.error.message}</p>}
      {asking && data !== undefined && (
        <AskPanel
          days={data.loggedDays}
          writable={data.mode === 'write'}
          onClose={() => {
            setAsking(false)
          }}
        />
      )}
      {data !== undefined && <Week data={data} />}
      {data !== undefined && <EditBox data={data} />}
      {data?.mode === 'shadow' && <Shadow data={data} />}
    </WidgetFrame>
  )
}

function Week({ data }: { data: Dashboard }) {
  const writable = data.mode === 'write'
  const tick = useAction(toggle, { invalidates: [dashboard] })
  const chip = useAction(split, { invalidates: [dashboard] })
  const end = useAction(endDay, { invalidates: [dashboard] })
  const moving = useAction(move, { invalidates: [dashboard] })
  const [over, setOver] = useState<string | null>(null)
  const error: CoreError | null = tick.error ?? chip.error ?? end.error ?? moving.error
  const drop = (group: string) => (e: DragEvent<HTMLElement>) => {
    e.preventDefault()
    setOver(null)
    const id = e.dataTransfer.getData('text/plain')
    if (id !== '') moving.mutate({ id, to: group })
  }
  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', margin: '0 0 6px' }}>
        <span style={{ ...label, flex: 1 }}>SPLIT</span>
        <button
          type="button"
          style={{ ...link, color: 'var(--wb-text-muted)', fontWeight: 400 }}
          disabled={!writable}
          onClick={() => {
            chip.mutate({ reset: true })
          }}
        >
          reset
        </button>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
        {data.split.map((s, i) => (
          <button
            key={s.name}
            type="button"
            aria-pressed={s.on}
            disabled={!writable}
            onClick={() => {
              chip.mutate({ name: s.name })
            }}
            style={{
              padding: '6px 10px',
              borderRadius: 10,
              fontSize: 12,
              fontWeight: 600,
              border: `1px solid ${s.on ? '#fff' : 'rgba(255,255,255,.19)'}`,
              background: s.on ? 'rgba(255,255,255,.9)' : 'rgba(255,255,255,.13)',
              color: s.on ? '#1e1e22' : 'rgba(255,255,255,.9)',
              textDecoration: s.on ? 'line-through' : 'none',
              cursor: writable ? 'pointer' : 'default',
            }}
          >
            {s.on ? '✔' : '○'} {i + 1}. {s.name}
          </button>
        ))}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', margin: '4px 0' }}>
        <div style={{ width: LABEL_W, display: 'flex', alignItems: 'center' }}>
          <span style={{ ...label, flex: 1 }}>THIS WEEK</span>
          <Button
            variant="primary"
            title="Lock in today and move to the next day"
            disabled={!writable || end.isPending}
            onClick={() => {
              end.mutate({})
            }}
            style={{ marginRight: 8 }}
          >
            End {data.cur}
          </Button>
        </div>
        {DAYS.map((d) => (
          <span
            key={d}
            style={{
              width: CELL_W,
              textAlign: 'center',
              fontSize: 11,
              fontWeight: 700,
              color: d === data.cur ? '#fff' : 'rgba(255,255,255,.53)',
            }}
          >
            {d}
          </span>
        ))}
      </div>
      {data.groups.map((g) => (
        <section
          key={g.name}
          aria-label={g.name}
          onDragOver={
            g.pins || !writable
              ? undefined
              : (e) => {
                  e.preventDefault()
                  setOver(g.name)
                }
          }
          onDragLeave={() => {
            setOver(null)
          }}
          onDrop={g.pins || !writable ? undefined : drop(g.name)}
          style={{
            margin: '2px 0',
            borderRadius: 8,
            background: over === g.name ? 'rgba(255,210,122,.13)' : 'transparent',
          }}
        >
          <div style={{ ...label, margin: '6px 2px 3px', fontSize: 10 }}>
            {g.name.toUpperCase()}
          </div>
          {g.rows.map((r) => (
            <div key={r.id} style={{ display: 'flex', alignItems: 'center', margin: '1px 0' }}>
              <div
                draggable={!g.pins && writable}
                onDragStart={(e) => {
                  e.dataTransfer.setData('text/plain', r.id)
                }}
                title={g.pins ? undefined : 'Drag to another meal'}
                style={{
                  width: LABEL_W - 6,
                  marginRight: 6,
                  borderRadius: 8,
                  padding: '4px 8px',
                  fontSize: 12,
                  fontWeight: 600,
                  background: 'rgba(255,255,255,.09)',
                  cursor: !g.pins && writable ? 'grab' : 'default',
                }}
              >
                {r.text}
              </div>
              {r.cells.map((c) =>
                c.due ? (
                  <button
                    key={c.day}
                    type="button"
                    aria-label={`${r.text} on ${c.day}`}
                    aria-pressed={c.done}
                    disabled={!writable}
                    onClick={() => {
                      tick.mutate({ day: c.day, id: r.id, done: !c.done })
                    }}
                    style={{
                      width: CELL_W - 6,
                      height: 26,
                      margin: '0 3px',
                      borderRadius: 7,
                      border: `1px solid ${c.done ? '#fff' : 'rgba(255,255,255,.16)'}`,
                      background: c.done
                        ? 'rgba(255,255,255,.9)'
                        : c.day === data.cur
                          ? 'rgba(255,255,255,.19)'
                          : 'rgba(255,255,255,.08)',
                      color: '#1e1e22',
                      fontWeight: 700,
                      cursor: writable ? 'pointer' : 'default',
                    }}
                  >
                    {c.done ? '✔' : ''}
                  </button>
                ) : (
                  <span key={c.day} style={{ width: CELL_W - 6, margin: '0 3px' }} />
                ),
              )}
            </div>
          ))}
        </section>
      ))}
      <p style={{ ...muted, margin: '8px 2px 0', color: 'rgba(255,255,255,.4)' }}>
        Drag a food onto another meal to move it.
      </p>
      {error !== null && (
        <p role="alert" style={{ ...muted, color: 'var(--wb-tone-warn-to)' }}>
          {error.message}
        </p>
      )}
    </>
  )
}

function EditBox({ data }: { data: Dashboard }) {
  const writable = data.mode === 'write'
  const run = useAction(editPlan, { invalidates: [dashboard] })
  const [text, setText] = useState('')
  const [status, setStatus] = useState<string | null>(null)
  const busy = run.isPending || data.editing
  const go = () => {
    const change = text.trim()
    if (change === '' || busy) return
    run.mutate(
      { change },
      {
        onSuccess: (out) => {
          setStatus(out.result)
          setText('')
        },
        onError: (err) => {
          setStatus(`Couldn't update: ${err.message}`)
        },
      },
    )
  }
  return (
    <div style={{ marginTop: 14 }}>
      <div style={{ ...label, marginBottom: 6 }}>CHANGE THE PLAN WITH AI</div>
      <form
        style={{ display: 'flex', gap: 8 }}
        onSubmit={(e) => {
          e.preventDefault()
          go()
        }}
      >
        <input
          aria-label="Change the plan"
          value={text}
          disabled={!writable}
          maxLength={1000}
          title='e.g. "put all the rice together" or "make it oats and rice in meal 1"'
          onChange={(e) => {
            setText(e.currentTarget.value)
          }}
          style={{
            flex: 1,
            minWidth: 0,
            padding: '5px 8px',
            borderRadius: 8,
            border: '1px solid var(--wb-control-border)',
            background: 'var(--wb-track)',
            color: 'var(--wb-text)',
            font: 'inherit',
          }}
        />
        <Button type="submit" variant="primary" disabled={!writable || busy || text.trim() === ''}>
          {busy ? 'Working...' : 'Apply'}
        </Button>
      </form>
      <p style={{ ...muted, margin: '6px 2px 0', color: 'rgba(255,255,255,.67)' }}>
        {busy
          ? 'Updating plan...'
          : (status ?? 'Type a change like "put all the rice together" and hit Enter.')}
      </p>
    </div>
  )
}

/** v0.1's "Import new plan PDF": the coach's PDF goes to Claude, and becomes the plan. */
function ImportPdf({ writable }: { writable: boolean }) {
  const input = useRef<HTMLInputElement>(null)
  const run = useAction(importPdf, { invalidates: [dashboard] })
  const [text, setText] = useState('Import new plan PDF')
  const pick = (file: File) => {
    setText('Reading plan...')
    const reader = new FileReader()
    reader.onload = () => {
      const url = typeof reader.result === 'string' ? reader.result : ''
      run.mutate(
        { pdf: url.slice(url.indexOf(',') + 1) },
        {
          onSuccess: () => {
            setText('New plan loaded ✔')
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
    reader.readAsDataURL(file)
  }
  return (
    <>
      <button
        type="button"
        style={link}
        disabled={!writable || run.isPending}
        onClick={() => input.current?.click()}
      >
        {text}
      </button>
      <input
        ref={input}
        type="file"
        accept="application/pdf"
        aria-label="Plan PDF"
        hidden
        onChange={(e) => {
          const file = e.currentTarget.files?.[0]
          if (file !== undefined) pick(file)
          e.currentTarget.value = ''
        }}
      />
    </>
  )
}

function AskPanel(props: { days: number; writable: boolean; onClose: () => void }) {
  const run = useAction(ask)
  const [q, setQ] = useState('What have I been missing most, and any patterns?')
  return (
    <div
      role="region"
      aria-label="Ask about my results"
      style={{
        marginBottom: 12,
        padding: '12px 14px',
        borderRadius: 14,
        background: 'rgba(22,22,26,.92)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center' }}>
        <b style={{ flex: 1 }}>Ask about my results</b>
        <Button aria-label="Close Ask" onClick={props.onClose}>
          ×
        </Button>
      </div>
      <p style={{ ...muted, margin: '2px 0 8px' }}>{props.days} logged days so far</p>
      <form
        style={{ display: 'flex', gap: 8 }}
        onSubmit={(e) => {
          e.preventDefault()
          if (q.trim() !== '' && !run.isPending) run.mutate({ question: q.trim() })
        }}
      >
        <input
          aria-label="Your question"
          value={q}
          disabled={!props.writable}
          maxLength={1000}
          onChange={(e) => {
            setQ(e.currentTarget.value)
          }}
          style={{
            flex: 1,
            minWidth: 0,
            padding: '6px 8px',
            borderRadius: 8,
            border: '1px solid var(--wb-control-border)',
            background: 'var(--wb-track)',
            color: 'var(--wb-text)',
            font: 'inherit',
          }}
        />
        <Button type="submit" variant="primary" disabled={!props.writable || run.isPending}>
          {run.isPending ? 'Thinking...' : 'Ask'}
        </Button>
      </form>
      {run.data !== undefined && (
        <p
          style={{
            fontSize: 12,
            whiteSpace: 'pre-wrap',
            margin: '10px 0 0',
            maxHeight: 380,
            overflowY: 'auto',
          }}
        >
          {run.data.answer}
        </p>
      )}
      {run.error !== null && (
        <p role="alert" style={{ ...muted, margin: '10px 0 0' }}>
          Couldn't get an answer: {run.error.message}
        </p>
      )}
    </div>
  )
}

function Shadow({ data }: { data: Dashboard }) {
  const p = data.parity
  const line =
    p === null
      ? 'Checking against v0.1…'
      : p.state === 'match'
        ? 'Matches v0.1'
        : p.state === 'missing'
          ? "v0.1's meal plan wasn't found"
          : `Differs from v0.1: ${p.parts.join(', ')}`
  return (
    <p
      style={{
        ...muted,
        margin: '12px 2px 0',
        background: gold,
        padding: '6px 8px',
        borderRadius: 8,
      }}
    >
      Read-only until the cutover: v0.1 still owns the plan. {line}
    </p>
  )
}
