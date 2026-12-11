// The timer wheel in a row's moves (the panel "⋯" opens): a short column of minutes that turns
// like a phone's timer, the middle row the pick, with Start beside it (ui/list.tsx). One wheel of
// minutes, 5 to 120 in fives, plus the task's own length when it is off that grid; no seconds.
// It turns by the mouse wheel (one notch, one row), a touch (the column scrolls and snaps to a
// row), a click on a row, and the keyboard (Up, Down, Home, End). The pick is saved as the task's
// length once the wheel rests, as the old length chips saved it (todo.update).
import { useFocusRing } from '@silas/ui'
import { useCallback, useEffect, useId, useRef, useState, type CSSProperties } from 'react'
import { MAX_BLOCK_MINUTES } from '../contract.ts'
import { number } from './styles.ts'

/** The wheel's grid: 5 to 120 minutes in fives. */
const WHEEL_STEP = 5
const WHEEL_MOST = 120

/** The wheel's minutes: the grid, plus each of `own` that is off it (a task's own length). */
export function wheelMinutes(...own: readonly number[]): number[] {
  const all = new Set<number>()
  for (let m = WHEEL_STEP; m <= WHEEL_MOST; m += WHEEL_STEP) all.add(m)
  for (const m of own) if (Number.isInteger(m) && m >= 1 && m <= MAX_BLOCK_MINUTES) all.add(m)
  return [...all].sort((a, b) => a - b)
}

/** A row's height, and how many rows show: the pick in the middle, one either side. */
const ROW = 24
const SHOWN = 3
/** How far a wheel or a trackpad moves before the wheel turns one row. */
const NOTCH = 40
/** How long the column rests after a touch scrolls it before its middle row is the pick. */
const SETTLE_MS = 120

const frame: CSSProperties = {
  position: 'relative',
  flex: 'none',
  width: 52,
  height: ROW * SHOWN,
  boxSizing: 'content-box',
  borderRadius: 8,
  border: '1px solid var(--wb-control-border)',
  background: 'var(--wb-control-bg)',
}
/** The quiet mark on the middle row: the pick. */
const band: CSSProperties = {
  position: 'absolute',
  left: 3,
  right: 3,
  top: ROW,
  height: ROW,
  borderRadius: 5,
  background: 'var(--wb-track)',
  pointerEvents: 'none',
}
const column: CSSProperties = {
  position: 'relative',
  height: '100%',
  overflowY: 'auto',
  overscrollBehavior: 'contain',
  scrollSnapType: 'y mandatory',
  scrollbarWidth: 'none',
  outline: 'none',
  borderRadius: 7,
}
const spacer: CSSProperties = { height: ROW }
const rowStyle = (on: boolean): CSSProperties => ({
  ...number,
  height: ROW,
  lineHeight: `${String(ROW)}px`,
  textAlign: 'center',
  fontSize: 13,
  fontWeight: on ? 600 : 400,
  color: on ? 'var(--wb-text)' : 'var(--wb-text-muted)',
  scrollSnapAlign: 'center',
  cursor: 'pointer',
  userSelect: 'none',
})

/** Puts the row at `index` in the middle: at once the first time, smoothly after. */
function centre(el: HTMLElement, index: number, smooth: boolean) {
  const top = index * ROW
  if (typeof el.scrollTo === 'function') el.scrollTo({ top, behavior: smooth ? 'smooth' : 'auto' })
  else el.scrollTop = top
}

/** Where a key moves the pick, or null for a key the wheel leaves alone. */
function keyTo(key: string, index: number, last: number): number | null {
  if (key === 'ArrowUp') return index - 1
  if (key === 'ArrowDown') return index + 1
  if (key === 'Home') return 0
  if (key === 'End') return last
  return null
}

/** The wheel: a listbox of minutes, the selected one in the middle. */
export function TimerWheel(props: {
  value: number
  options: readonly number[]
  onChange: (minutes: number) => void
  label?: string
}) {
  const { value, options, onChange } = props
  const id = useId()
  const optionId = (m: number) => `${id}-${String(m)}`
  const index = Math.max(0, options.indexOf(value))
  const scroller = useRef<HTMLDivElement>(null)
  const ring = useFocusRing()
  // The latest of what the listeners read, so they are bound once.
  const latest = useRef({ index, options, onChange })
  useEffect(() => {
    latest.current = { index, options, onChange }
  })
  const turnTo = useCallback((to: number) => {
    const { index: at, options: all, onChange: change } = latest.current
    const next = Math.min(Math.max(to, 0), all.length - 1)
    const minutes = all[next]
    if (next !== at && minutes !== undefined) change(minutes)
  }, [])

  // The pick goes to the middle whenever it changes, however it changed.
  const placed = useRef(false)
  useEffect(() => {
    const el = scroller.current
    if (el === null) return
    centre(el, index, placed.current)
    placed.current = true
  }, [index])

  // The mouse wheel turns it one row a notch, and the page doesn't scroll under it; a touch
  // scrolls the column, and the row in its middle is the pick once it rests.
  useEffect(() => {
    const el = scroller.current
    if (el === null) return
    let travel = 0
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? ROW * SHOWN : 1)
      travel += delta
      if (Math.abs(travel) < NOTCH && Math.abs(delta) < NOTCH) return
      const rows = Math.sign(travel)
      travel = 0
      turnTo(latest.current.index + rows)
    }
    let rest: ReturnType<typeof setTimeout> | undefined
    const onScroll = () => {
      clearTimeout(rest)
      rest = setTimeout(() => {
        turnTo(Math.round(el.scrollTop / ROW))
      }, SETTLE_MS)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      clearTimeout(rest)
      el.removeEventListener('wheel', onWheel)
      el.removeEventListener('scroll', onScroll)
    }
  }, [turnTo])

  return (
    // The keyboard's focus ring goes on the frame: the column scrolls, and would clip it.
    <div style={{ ...frame, ...ring.ring }}>
      <span aria-hidden style={band} />
      <div
        ref={scroller}
        role="listbox"
        aria-label={props.label ?? 'Timer length, minutes'}
        aria-activedescendant={optionId(options[index] ?? value)}
        tabIndex={0}
        data-wheel=""
        style={column}
        {...ring.focus}
        onKeyDown={(e) => {
          const to = keyTo(e.key, index, options.length - 1)
          if (to === null) return
          e.preventDefault()
          turnTo(to)
        }}
      >
        <div aria-hidden style={spacer} />
        {options.map((m) => (
          <div
            key={m}
            id={optionId(m)}
            role="option"
            aria-selected={m === value}
            style={rowStyle(m === value)}
            onClick={() => {
              if (m !== value) onChange(m)
            }}
          >
            {m}
          </div>
        ))}
        <div aria-hidden style={spacer} />
      </div>
    </div>
  )
}

/** How long the wheel rests before its pick is saved as the task's length. */
const SAVE_AFTER_MS = 400

/**
 * A task's length as the wheel turns it: the pick at once, saved by `save` once the wheel has
 * rested SAVE_AFTER_MS (one call, not one a row), or at once by `flush` (Start, and the panel
 * closing). A pick back on the saved length saves nothing. Until the owner turns it, and again
 * once the board's length changes with no turn waiting, the pick is the task's length as the
 * board has it.
 */
export function useSettledLength(own: number, save: (minutes: number) => void) {
  const [turned, setTurned] = useState<number | null>(null)
  const waiting = useRef<{ minutes: number; timer: ReturnType<typeof setTimeout> } | null>(null)
  /** The length last sent to `save`, until the board's length next changes. */
  const sent = useRef<number | null>(null)
  const latest = useRef({ own, save })
  useEffect(() => {
    latest.current = { own, save }
  })
  const flush = useCallback(() => {
    const w = waiting.current
    if (w === null) return
    clearTimeout(w.timer)
    waiting.current = null
    if (w.minutes === latest.current.own) return
    sent.current = w.minutes
    latest.current.save(w.minutes)
  }, [])
  const turn = useCallback(
    (minutes: number) => {
      setTurned(minutes)
      if (waiting.current !== null) clearTimeout(waiting.current.timer)
      waiting.current = { minutes, timer: setTimeout(flush, SAVE_AFTER_MS) }
    },
    [flush],
  )
  // A turn not saved yet when the panel closes is saved then.
  useEffect(() => flush, [flush])
  // The board's length changed (the save came back, or Silas set it elsewhere): the pick follows
  // it, unless a turn still waits to be saved, or a late read from an earlier save brought a length
  // other than the one just sent.
  useEffect(() => {
    const settled = sent.current === null || own === sent.current
    if (waiting.current === null && settled) setTurned(null)
    sent.current = null
  }, [own])
  return { pick: turned ?? own, turn, flush }
}
