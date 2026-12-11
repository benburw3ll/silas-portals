// "Shrink it"'s review (the owner's finding, 2026-11-27: Claude's steps can name things the task
// never said, so nothing lands on the list before the owner has seen it). A panel over the body
// with Claude's suggested steps, each one's title and minutes editable and removable, a line to
// add another, and Confirm split, which puts them in the task's place (todo.shrink with steps).
// Cancel, Escape or a press outside the panel leave the task as it was; while "Splitting…" none
// of them closes the panel, which stays until the split lands or shows why it didn't.
import { Button } from '@silas/ui'
import { useEffect, useId, useRef, useState, type CSSProperties } from 'react'
import { MAX_BLOCK_MINUTES, MAX_SPLIT_STEPS, MAX_TITLE_CHARS, type SplitStep } from '../contract.ts'
import { alertLine, field, iconButton, muted, plainList, quiet } from './styles.ts'

const scrim: CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 50,
  display: 'grid',
  placeItems: 'center',
  padding: 16,
  background: 'rgb(0 0 0 / 0.45)',
}
const panel: CSSProperties = {
  boxSizing: 'border-box',
  width: 'min(440px, 100%)',
  maxHeight: '100%',
  overflowY: 'auto',
  display: 'grid',
  gap: 12,
  padding: 18,
  borderRadius: 12,
  border: '1px solid var(--wb-menu-border)',
  background: 'var(--wb-menu-bg)',
  color: 'var(--wb-text)',
  boxShadow: '0 18px 48px rgb(0 0 0 / 0.45)',
}
const stepRow: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) 56px auto auto',
  alignItems: 'center',
  gap: 6,
  padding: '3px 0',
}
const minutesField: CSSProperties = { ...field, padding: '5px 6px', textAlign: 'right' }

interface Row {
  key: number
  title: string
  minutes: string
}

/** The rows as steps to send: blank titles left out, minutes held to 1 to the longest block. */
export function stepsOf(rows: readonly Pick<Row, 'title' | 'minutes'>[]): SplitStep[] {
  return rows.flatMap((r) => {
    const title = r.title.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_CHARS)
    if (title === '') return []
    const n = Math.round(Number(r.minutes))
    const minutes = Number.isFinite(n) ? Math.min(Math.max(n, 1), MAX_BLOCK_MINUTES) : 10
    return [{ title, minutes }]
  })
}

export function SplitReview(props: {
  title: string
  steps: readonly SplitStep[]
  busy: boolean
  error: string | null
  onConfirm: (steps: SplitStep[]) => void
  onCancel: () => void
}) {
  // Claude's steps are keys 0 to n-1; an added step takes the next key, in its click only.
  const next = useRef(props.steps.length)
  const [rows, setRows] = useState<Row[]>(() =>
    props.steps.map((s, key) => ({ key, title: s.title, minutes: String(s.minutes) })),
  )
  const heading = useId()
  const first = useRef<HTMLInputElement>(null)
  // The latest Cancel, and whether a split is on its way, read by the key listener, which is added
  // once: a new one each render would pull the focus back to the first step on every change.
  const cancel = useRef(props.onCancel)
  const busy = useRef(props.busy)
  useEffect(() => {
    cancel.current = props.onCancel
    busy.current = props.busy
  })
  useEffect(() => {
    first.current?.focus()
    // Caught first and kept: Escape closes this panel only, never the body under it too. While
    // "Splitting…", it closes nothing, as Cancel then can't: the split lands, or its failure shows.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      if (!busy.current) cancel.current()
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
    }
  }, [])
  const set = (key: number, change: Partial<Row>) => {
    setRows((now) => now.map((r) => (r.key === key ? { ...r, ...change } : r)))
  }
  const steps = stepsOf(rows)
  return (
    <div
      style={scrim}
      data-split-review=""
      onPointerDown={(e) => {
        if (e.target === e.currentTarget && !props.busy) props.onCancel()
      }}
    >
      <div role="dialog" aria-modal="true" aria-labelledby={heading} style={panel}>
        <div style={{ display: 'grid', gap: 4 }}>
          <h3 id={heading} style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>
            Split “{props.title}”
          </h3>
          <p style={muted}>Change, add or remove steps. Nothing changes until you confirm.</p>
        </div>
        <ul style={plainList}>
          {rows.map((r, i) => (
            <li key={r.key} style={stepRow}>
              <input
                ref={i === 0 ? first : undefined}
                aria-label={`Step ${String(i + 1)}`}
                value={r.title}
                maxLength={MAX_TITLE_CHARS}
                placeholder="A small step"
                disabled={props.busy}
                onChange={(e) => {
                  set(r.key, { title: e.currentTarget.value })
                }}
                style={{ ...field, padding: '5px 8px' }}
              />
              <input
                type="number"
                aria-label={`Minutes for step ${String(i + 1)}`}
                min={1}
                max={MAX_BLOCK_MINUTES}
                value={r.minutes}
                disabled={props.busy}
                onChange={(e) => {
                  set(r.key, { minutes: e.currentTarget.value })
                }}
                style={minutesField}
              />
              <span aria-hidden style={{ ...muted, fontSize: 12 }}>
                min
              </span>
              <Button
                style={{ ...quiet, ...iconButton }}
                aria-label={`Remove step ${String(i + 1)}`}
                title="Remove this step"
                disabled={props.busy}
                onClick={() => {
                  setRows((now) => now.filter((x) => x.key !== r.key))
                }}
              >
                ×
              </Button>
            </li>
          ))}
        </ul>
        {rows.length < MAX_SPLIT_STEPS && (
          <div>
            <Button
              style={quiet}
              disabled={props.busy}
              onClick={() => {
                const key = next.current++
                setRows((now) => [...now, { key, title: '', minutes: '10' }])
              }}
            >
              + Add a step
            </Button>
          </div>
        )}
        {props.error !== null && (
          <p role="alert" style={alertLine}>
            {props.error}
          </p>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button style={quiet} disabled={props.busy} onClick={props.onCancel}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={props.busy || steps.length === 0}
            onClick={() => {
              props.onConfirm(steps)
            }}
          >
            {props.busy ? 'Splitting…' : 'Confirm split'}
          </Button>
        </div>
      </div>
    </div>
  )
}
