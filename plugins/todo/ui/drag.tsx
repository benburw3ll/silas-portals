// Dragging a task between a day and the Backlog (#1311): one more way to do what a row's "Move to"
// does. An open row pressed with a mouse or a pen and moved a few pixels lifts as a small label
// that follows the pointer; the day or the Backlog under it is marked with a hairline; letting go
// there calls todo.plan with that day, or null for the Backlog. A drop where the task already is,
// a release anywhere else, or Escape changes nothing. Built on pointer events, not on `draggable`:
// the desktop shell's webviews keep their native drop handler, which swallows HTML5 drag events on
// Windows. Touch never drags (a touch scrolls), and a drag never reorders a list: the order stays
// the server's.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import { plan, type Task } from '../contract.ts'
import { useChange } from './hooks.ts'
import { alertLine, ellipsis } from './styles.ts'

/** The Backlog's drop target; a day's is its "YYYY-MM-DD" key. */
export const BACKLOG_ZONE = 'backlog'
/** How far a press moves before it is a drag, so a click stays a click. */
const SLOP = 6
/** What a press must not start on: the row's own controls keep their presses. */
const CONTROLS = 'button, input, select, textarea, a, [role="checkbox"], [data-task-more]'

interface Dragging {
  id: string
  title: string
  /** Where the task is now: its day's key, or the Backlog's. */
  from: string
}

interface Drag {
  dragging: Dragging | null
  /** The drop target under the pointer. */
  over: string | null
  begin: (t: Task, e: ReactPointerEvent) => void
}

const DragContext = createContext<Drag | null>(null)

/** The drag, for a row; null outside the lists (a row then never lifts). */
export const useDrag = (): Drag | null => useContext(DragContext)

// The hairline a pointed row has (ui/list.tsx): the accent, never a state colour.
const lit: CSSProperties = {
  outline: '1px solid var(--wb-tone-info)',
  outlineOffset: 3,
  borderRadius: 8,
}

/**
 * A drop target's props: `zone` is a day's key or BACKLOG_ZONE, null for a place that takes no
 * drop (a day gone by). Lit while a task from somewhere else is held over it.
 */
export function useDropZone(zone: string | null): { 'data-drop'?: string; style: CSSProperties } {
  const drag = useDrag()
  if (zone === null || drag === null) return { style: {} }
  const on = drag.dragging !== null && drag.over === zone && drag.dragging.from !== zone
  return { 'data-drop': zone, style: on ? lit : {} }
}

const ghost: CSSProperties = {
  ...ellipsis,
  position: 'fixed',
  left: 0,
  top: 0,
  zIndex: 1000,
  maxWidth: 240,
  padding: '4px 10px',
  borderRadius: 6,
  border: '1px solid var(--wb-menu-border)',
  background: 'var(--wb-menu-bg)',
  color: 'var(--wb-menu-text)',
  fontSize: 12,
  // The pointer reads what is under the label, never the label.
  pointerEvents: 'none',
}

/** The label's place: just off the pointer, so the target under it stays in view. */
const beside = (p: { x: number; y: number }) =>
  `translate(${String(p.x + 12)}px, ${String(p.y + 12)}px)`

/** The drop target under a point: the element there, else the event's own target (no layout). */
function zoneAt(e: PointerEvent): string | null {
  const at =
    typeof document.elementFromPoint === 'function'
      ? document.elementFromPoint(e.clientX, e.clientY)
      : null
  const el = at ?? (e.target instanceof Element ? e.target : null)
  return el?.closest('[data-drop]')?.getAttribute('data-drop') ?? null
}

/** Round the lists: holds the one drag and plans the task where it is dropped. */
export function DragProvider({ children }: { children: ReactNode }) {
  const planning = useChange(plan)
  const [dragging, setDragging] = useState<Dragging | null>(null)
  const [over, setOver] = useState<string | null>(null)
  // The press that may become a drag, and the listeners that follow it.
  const press = useRef<{ task: Dragging; x: number; y: number; lifted: boolean } | null>(null)
  const label = useRef<HTMLDivElement | null>(null)
  // Where the pointer is: the label is put there the moment it shows, and by hand after that,
  // so its place is never part of a render.
  const at = useRef({ x: 0, y: 0 })
  const showLabel = useCallback((el: HTMLDivElement | null) => {
    label.current = el
    if (el !== null) el.style.transform = beside(at.current)
  }, [])
  const stop = useRef<(() => void) | null>(null)
  const mutate = planning.mutate

  const end = useCallback(() => {
    stop.current?.()
    stop.current = null
    press.current = null
    setDragging(null)
    setOver(null)
  }, [])
  useEffect(() => end, [end])

  const begin = useCallback(
    (t: Task, e: ReactPointerEvent) => {
      if (e.button !== 0 || e.pointerType === 'touch' || t.status !== 'open') return
      if (e.target instanceof Element && e.target.closest(CONTROLS) !== null) return
      end()
      const task = { id: t.id, title: t.title, from: t.day ?? BACKLOG_ZONE }
      press.current = { task, x: e.clientX, y: e.clientY, lifted: false }
      const place = (m: PointerEvent) => {
        at.current = { x: m.clientX, y: m.clientY }
        // Moved by hand between renders, so a move redraws nothing but the label.
        if (label.current !== null) label.current.style.transform = beside(at.current)
      }
      const move = (m: PointerEvent) => {
        const p = press.current
        if (p === null) return
        place(m)
        if (!p.lifted) {
          if (Math.hypot(m.clientX - p.x, m.clientY - p.y) < SLOP) return
          p.lifted = true
          // A drag selects no text on its way.
          window.getSelection()?.removeAllRanges()
          document.body.style.userSelect = 'none'
          document.body.style.cursor = 'grabbing'
          setDragging(p.task)
        }
        setOver(zoneAt(m))
      }
      const up = (m: PointerEvent) => {
        const p = press.current
        const zone = p?.lifted === true ? zoneAt(m) : null
        end()
        if (p === null || zone === null || zone === p.task.from) return
        mutate({ id: p.task.id, day: zone === BACKLOG_ZONE ? null : zone })
      }
      const key = (k: KeyboardEvent) => {
        if (k.key === 'Escape') end()
      }
      document.addEventListener('pointermove', move)
      document.addEventListener('pointerup', up)
      document.addEventListener('pointercancel', end)
      document.addEventListener('keydown', key)
      stop.current = () => {
        document.removeEventListener('pointermove', move)
        document.removeEventListener('pointerup', up)
        document.removeEventListener('pointercancel', end)
        document.removeEventListener('keydown', key)
        document.body.style.userSelect = ''
        document.body.style.cursor = ''
      }
    },
    [end, mutate],
  )

  const value = useMemo(() => ({ dragging, over, begin }), [dragging, over, begin])
  return (
    <DragContext.Provider value={value}>
      {children}
      {dragging !== null && (
        <div ref={showLabel} data-drag-label="" aria-hidden style={ghost}>
          {dragging.title}
        </div>
      )}
      {planning.error !== null && (
        <p role="alert" style={alertLine}>
          {planning.error.message}
        </p>
      )}
    </DragContext.Provider>
  )
}
