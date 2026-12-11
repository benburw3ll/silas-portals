// Dragging a task between a day and the Backlog (#1311): one more way to do what a row's "Move to"
// does. An open row pressed with a mouse or a pen and moved a few pixels lifts as a small label
// that follows the pointer; the day or the Backlog under it is marked with a hairline; letting go
// there calls todo.plan with that day, or null for the Backlog. A row of a photo's loose list
// (ui/loose.tsx) lifts the same way and is not a task yet: let go on a day or the Backlog, it
// becomes one there, and on a room's chip, one in that room's Backlog (todo.suggestionAdd with its
// number only), one at a time: a row let go while another is being placed sends nothing. A drop
// where the task already is, a release anywhere else, or Escape changes nothing. Built on pointer
// events, not on `draggable`: the desktop shell's webviews keep their native drop handler, which
// swallows HTML5 drag events on Windows. Touch never drags (a touch scrolls), and a drag never
// reorders a list: the order stays the server's.
import { useAction } from '@silas/sdk/react'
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
import { board, days, plan, suggestion, suggestionAdd, type Task } from '../contract.ts'
import { useChange } from './hooks.ts'
import { alertLine, ellipsis } from './styles.ts'

/** The Backlog's drop target; a day's is its "YYYY-MM-DD" key. */
export const BACKLOG_ZONE = 'backlog'
/** A room chip's drop target is this and the room's id (ui/loose.tsx): its Backlog, in that room. */
export const ROOM_ZONE = 'room:'
/** Where a row of a photo's list is lifted from: no day, no Backlog, nothing yet. */
const LOOSE = 'loose'
/** How far a press moves before it is a drag, so a click stays a click. */
const SLOP = 6
/** What a press must not start on: the row's own controls keep their presses. */
const CONTROLS = 'button, input, select, textarea, a, [role="checkbox"], [data-task-more]'

/** A row of a photo's list (ui/loose.tsx): its list, its number there and its title. */
export interface LooseRow {
  list: string
  n: number
  title: string
}

interface Dragging {
  /** The task's id, or the photo's list's id and the row's number. */
  id: string
  title: string
  /** Where it is now: a task's day's key or the Backlog's; a loose row's LOOSE. */
  from: string
  /** The row of a photo's list being dragged; null for a task. */
  loose: LooseRow | null
}

interface Drag {
  dragging: Dragging | null
  /** The drop target under the pointer. */
  over: string | null
  /** A dropped row of a photo's list is being placed: its list's buttons wait for the answer. */
  busy: boolean
  begin: (t: Task, e: ReactPointerEvent) => void
  /** Lifts a row of a photo's list. */
  lift: (row: LooseRow, e: ReactPointerEvent) => void
  /**
   * What the last placing of a photo's rows said (alreadyLine), dropped or pressed, with the list
   * it is about: shown under that list, and once it has closed, until another list shows. Null
   * when there is nothing to say.
   */
  said: Said | null
  say: (said: Said | null) => void
}

/** A placing's line and the photo's list it is about. */
export interface Said {
  list: string
  line: string
}

const DragContext = createContext<Drag | null>(null)

/** The drag, for a row; null outside the lists (a row then never lifts). */
export const useDrag = (): Drag | null => useContext(DragContext)

/**
 * The rows of a photo's list that an open task already had, as todo.suggestionAdd answers them in
 * `already`: they leave the list and nothing is added, so the open task stays on its own day and
 * in its own room. Null when there are none.
 */
function alreadyLine(already: readonly Pick<Task, 'title'>[]): string | null {
  const titles = [...new Set(already.map((t) => `"${t.title}"`))]
  if (titles.length === 0) return null
  if (titles.length === 1)
    return `${String(titles[0])} is already on the list; it stays where it is.`
  const last = titles.pop()
  return `${titles.join(', ')} and ${String(last)} are already on the list; they stay where they are.`
}

/** alreadyLine, kept with the photo's list it is about; null when there is nothing to say. */
export function alreadySaid(list: string, already: readonly Pick<Task, 'title'>[]): Said | null {
  const line = alreadyLine(already)
  return line === null ? null : { list, line }
}

/**
 * Where a row of a photo's list goes when let go on `zone`, as todo.suggestionAdd takes it: a day,
 * the Backlog (null), or a room's chip, which is the Backlog in that room (a room says where, not
 * when).
 */
export function looseTo(zone: string): { day: string | null; room?: string } {
  if (zone === BACKLOG_ZONE) return { day: null }
  if (zone.startsWith(ROOM_ZONE)) return { day: null, room: zone.slice(ROOM_ZONE.length) }
  return { day: zone }
}

// The hairline a pointed row has (ui/list.tsx): the accent, never a state colour.
const lit: CSSProperties = {
  outline: '1px solid var(--wb-tone-info)',
  outlineOffset: 3,
  borderRadius: 8,
}

/**
 * A drop target's props: `zone` is a day's key, BACKLOG_ZONE or a room's chip, null for a place
 * that takes no drop (a day gone by). Lit while something from somewhere else is held over it.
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

/**
 * Round the lists (and the photo's loose list over them): holds the one drag, plans a task where
 * it is dropped, and adds a loose row there.
 */
export function DragProvider({ children }: { children: ReactNode }) {
  const planning = useChange(plan)
  const adding = useAction(suggestionAdd, { invalidates: [suggestion, board, days] })
  const [dragging, setDragging] = useState<Dragging | null>(null)
  const [over, setOver] = useState<string | null>(null)
  // The press that may become a drag, and the listeners that follow it.
  const press = useRef<{ item: Dragging; x: number; y: number; lifted: boolean } | null>(null)
  const label = useRef<HTMLDivElement | null>(null)
  // Where the pointer is: the label is put there the moment it shows, and by hand after that,
  // so its place is never part of a render.
  const at = useRef({ x: 0, y: 0 })
  const showLabel = useCallback((el: HTMLDivElement | null) => {
    label.current = el
    if (el !== null) el.style.transform = beside(at.current)
  }, [])
  const stop = useRef<(() => void) | null>(null)
  // A loose row being placed now, set the moment it is sent: a second drop before the answer
  // (read in listeners made when its press began) sends nothing.
  const placing = useRef(false)
  const [said, say] = useState<Said | null>(null)
  const plant = planning.mutate
  const add = adding.mutate

  const end = useCallback(() => {
    stop.current?.()
    stop.current = null
    press.current = null
    setDragging(null)
    setOver(null)
  }, [])
  useEffect(() => end, [end])

  /** Lets go of `item` on `zone`: a task is planned there, a loose row added there. */
  const drop = useCallback(
    (item: Dragging, zone: string) => {
      if (item.loose !== null) {
        // One placement at a time: the server reads the list, adds and writes it back.
        if (placing.current) return
        placing.current = true
        say(null)
        const list = item.loose.list
        add(
          { id: list, only: [item.loose.n], ...looseTo(zone) },
          {
            onSuccess: (out) => {
              say(alreadySaid(list, out.already))
            },
            onSettled: () => {
              placing.current = false
            },
          },
        )
        return
      }
      // A room's chip shows for a loose row only: a task keeps its room on a drag.
      if (zone.startsWith(ROOM_ZONE)) return
      plant({ id: item.id, day: zone === BACKLOG_ZONE ? null : zone })
    },
    [add, plant],
  )

  const hold = useCallback(
    (item: Dragging, e: ReactPointerEvent) => {
      if (e.button !== 0 || e.pointerType === 'touch') return
      if (e.target instanceof Element && e.target.closest(CONTROLS) !== null) return
      end()
      press.current = { item, x: e.clientX, y: e.clientY, lifted: false }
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
          setDragging(p.item)
        }
        setOver(zoneAt(m))
      }
      const up = (m: PointerEvent) => {
        const p = press.current
        const zone = p?.lifted === true ? zoneAt(m) : null
        end()
        if (p === null || zone === null || zone === p.item.from) return
        drop(p.item, zone)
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
    [end, drop],
  )

  const begin = useCallback(
    (t: Task, e: ReactPointerEvent) => {
      if (t.status !== 'open') return
      hold({ id: t.id, title: t.title, from: t.day ?? BACKLOG_ZONE, loose: null }, e)
    },
    [hold],
  )
  const lift = useCallback(
    (row: LooseRow, e: ReactPointerEvent) => {
      hold({ id: `${row.list}#${String(row.n)}`, title: row.title, from: LOOSE, loose: row }, e)
    },
    [hold],
  )

  const busy = adding.isPending
  const value = useMemo(
    () => ({ dragging, over, busy, begin, lift, said, say }),
    [dragging, over, busy, begin, lift, said],
  )
  const failed = planning.error ?? adding.error
  return (
    <DragContext.Provider value={value}>
      {children}
      {dragging !== null && (
        <div ref={showLabel} data-drag-label="" aria-hidden style={ghost}>
          {dragging.title}
        </div>
      )}
      {failed !== null && (
        <p role="alert" style={alertLine}>
          {failed.message}
        </p>
      )}
    </DragContext.Provider>
  )
}
