// A photo's loose list (ADR-0057, amended): the open list made of a photo, at the top of the List
// view, whatever door started it (the body's Photo to list, ui/photo.tsx, or a photo sent to the
// bot). It is read from todo.suggestion, again on every todo.updated. Nothing in it is a task: a
// row becomes one only when the owner moves it. A row drags (ui/drag.tsx) onto today, a day or the
// Backlog, or onto a room's chip, which shows under the rows while a row is held and makes it a
// task in that room's Backlog (a room says where, not when). The same from the row's ⋯ without
// dragging: Today, Tomorrow, a day, Backlog and each room. × takes a row off the list. Under the
// rows: Add all to today, All to the Backlog, and Discard the rest, which puts the list away (its
// photo stays kept). A row placed is todo.suggestionAdd with its number only; the list closes by
// itself once its last row is placed or taken off. A row whose title an open task already has
// leaves the list and adds nothing (that task stays where it is): a line names it, even once the
// list has closed, until the next photo's list shows. While one change to the list is on its way (a press here or a dropped row), the
// buttons wait and no row lifts. The tips fold under one line.
import { useAction, useQuery } from '@silas/sdk/react'
import { Button, Num } from '@silas/ui'
import { useEffect, useState, type CSSProperties, type ReactElement } from 'react'
import {
  board,
  days,
  roomPhotos,
  suggestion,
  suggestionAdd,
  suggestionEdit,
  updated,
  type Board,
  type PhotoAdvice,
  type Room,
  type SuggestedTask,
} from '../contract.ts'
import { alreadySaid, ROOM_ZONE, useDrag, useDropZone } from './drag.tsx'
import { areaColor } from './palette.ts'
import { messageOf } from './panel-shared.tsx'
import { PhotoThumb } from './room-photos.tsx'
import {
  alertLine,
  backlogMove,
  bar,
  buttons,
  cap,
  chip,
  ellipsis,
  field,
  heading,
  iconButton,
  muted,
  plainList,
  quiet,
  secondary,
  stack,
} from './styles.ts'
import { addDays, pickedDay } from './time.ts'

/** Where a placed row goes, as todo.suggestionAdd takes it: no day is today. */
interface Where {
  day?: string | null
  room?: string
}

const panel: CSSProperties = {
  ...stack(8),
  padding: '10px 12px',
  borderRadius: 10,
  border: '1px solid var(--wb-card-border)',
  background: 'var(--wb-card-bg)',
}
/** A line of a row's places: its label on one line, as wide as the longest ("In a room"). */
const placeLabel: CSSProperties = { ...cap, flex: 'none', width: 76, whiteSpace: 'nowrap' }
/** The line under the rows: its buttons, or the rooms' chips while a row is held, one height. */
const foot: CSSProperties = { ...buttons, gap: 6, minHeight: 30 }

/** The rooms in the owner's order. */
const inOrder = (rooms: readonly Room[]) => [...rooms].sort((x, y) => x.sort - y.sort)

/**
 * The open photo's list as a loose list. While there is none, nothing at all, or only the line
 * its last placing left (rows already on the list), since that closed it. A line about another
 * list goes once a new photo's list shows: it never names the last list's rows under the next.
 */
export function LooseList({ b }: { b: Board }) {
  const q = useQuery(suggestion, {}, { refreshOn: [updated] })
  const drag = useDrag()
  const said = drag?.said ?? null
  const say = drag?.say
  const list = q.data?.suggestion ?? null
  const stale = list !== null && said !== null && said.list !== list.id
  useEffect(() => {
    if (stale) say?.(null)
  }, [stale, say])
  if (list === null) return said === null ? null : <Said line={said.line} />
  return <Loose key={list.id} list={list} b={b} said={said?.list === list.id ? said.line : null} />
}

/** Rows a placing left untouched, because an open task already had their titles. */
function Said({ line }: { line: string }) {
  return (
    <p role="status" style={secondary}>
      {line}
    </p>
  )
}

function Loose({ list, b, said }: { list: PhotoAdvice; b: Board; said: string | null }) {
  const drag = useDrag()
  const [tips, setTips] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const adding = useAction(suggestionAdd, { invalidates: [suggestion, board, days] })
  const editing = useAction(suggestionEdit, { invalidates: [suggestion, board, roomPhotos] })
  // A row dropped on a day or a room is placed through the drag: the buttons wait for it too.
  const busy = adding.isPending || editing.isPending || drag?.busy === true
  const rooms = inOrder(b.rooms)
  const n = list.tasks.length
  const fresh = () => {
    setError(null)
    drag?.say(null)
  }
  const failed = {
    onError: (err: unknown) => {
      setError(messageOf(err))
    },
  }
  /**
   * Places rows (all that are left without `only`) where the owner put them. The answer is read
   * even once the list has closed (its last rows placed), so rows an open task already had are
   * named, never gone without a word.
   */
  const place = (where: Where, only?: number) => {
    fresh()
    adding
      .mutateAsync({ id: list.id, ...(only === undefined ? {} : { only: [only] }), ...where })
      .then((out) => {
        drag?.say(alreadySaid(list.id, out.already))
      }, failed.onError)
  }
  /** Takes a row off the list; the last one puts the list away with it. */
  const takeOff = (row: number) => {
    fresh()
    editing.mutate({ id: list.id, drop: [row], ...(n === 1 ? { discard: true } : {}) }, failed)
  }
  // While a row of this list is held: the rooms' chips take the buttons' place, so nothing under
  // the panel moves while it is dragged.
  const held = drag?.dragging?.loose?.list === list.id
  return (
    <section aria-label="From your photo" data-loose={list.id} style={panel}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
        <h2 style={{ ...heading, margin: 0 }}>
          <span>From your photo</span>
          {n > 0 && <Num>{n}</Num>}
        </h2>
        {list.roomName !== null && (
          <span style={{ ...muted, ...ellipsis, marginLeft: 'auto' }}>{list.roomName}</span>
        )}
      </div>
      {(list.photoId !== null || list.summary !== '' || list.tips.length > 0) && (
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, minWidth: 0 }}>
          {list.photoId !== null && (
            <PhotoThumb id={list.photoId} size={40} alt="The photo these came from" />
          )}
          <div style={{ ...stack(2), flex: 1 }}>
            {list.summary !== '' && (
              <p style={{ ...secondary, overflowWrap: 'anywhere' }}>{list.summary}</p>
            )}
            {list.tips.length > 0 && (
              <span>
                <Button
                  style={{ ...quiet, padding: '2px 0' }}
                  aria-expanded={tips}
                  onClick={() => {
                    setTips(!tips)
                  }}
                >
                  {tips ? 'Hide the tips' : list.tips.length === 1 ? 'A tip' : 'Tips'}{' '}
                  <span aria-hidden>{tips ? '▾' : '▸'}</span>
                </Button>
              </span>
            )}
            {tips && (
              <ul style={{ ...secondary, margin: 0, paddingLeft: 18, display: 'grid', gap: 2 }}>
                {list.tips.map((tip, i) => (
                  <li key={i} style={{ overflowWrap: 'anywhere' }}>
                    {tip}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
      {n > 0 ? (
        <ul style={plainList} aria-label="Tasks from the photo">
          {list.tasks.map((t) => (
            <LooseLine
              key={t.n}
              t={t}
              list={list.id}
              b={b}
              rooms={rooms}
              busy={busy}
              onPlace={(where) => {
                place(where, t.n)
              }}
              onTakeOff={() => {
                takeOff(t.n)
              }}
            />
          ))}
        </ul>
      ) : (
        <p style={muted}>Nothing left on this list.</p>
      )}
      {held && rooms.length > 0 ? (
        <div role="group" aria-label="Into a room" data-room-chips="" style={foot}>
          <span style={muted}>Into a room's Backlog</span>
          {rooms.map((r) => (
            <RoomChip key={r.id} room={r} />
          ))}
        </div>
      ) : (
        <div style={foot}>
          {n > 0 && (
            <Button
              disabled={busy}
              onClick={() => {
                place({})
              }}
            >
              Add all to today
            </Button>
          )}
          {n > 0 && (
            <Button
              style={backlogMove}
              disabled={busy}
              onClick={() => {
                place({ day: null })
              }}
            >
              All to the Backlog
            </Button>
          )}
          <Button
            style={quiet}
            disabled={busy}
            title="Puts this list away. The photo stays kept."
            onClick={() => {
              fresh()
              editing.mutate({ id: list.id, discard: true }, failed)
            }}
          >
            {n === 0 ? 'Put it away' : 'Discard the rest'}
          </Button>
        </div>
      )}
      {n > 0 && (
        <p style={muted}>
          {`Drag a row onto ${rooms.length > 0 ? 'a day, the Backlog or a room' : 'a day or the Backlog'}, or place it from its ⋯. Only what you move is kept.`}
        </p>
      )}
      {said !== null && <Said line={said} />}
      {error !== null && (
        <p role="alert" style={alertLine}>
          {error}
        </p>
      )}
    </section>
  )
}

/** A room's chip while a row is held: a drop there is a task in that room's Backlog. */
function RoomChip({ room }: { room: Room }) {
  const zone = useDropZone(`${ROOM_ZONE}${room.id}`)
  return (
    <span
      data-drop={zone['data-drop']}
      data-room-chip={room.id}
      style={{ ...chip(false), display: 'inline-flex', alignItems: 'center', ...zone.style }}
    >
      {room.name}
    </span>
  )
}

/**
 * One row of the list: its category's bar, its title (where a drag starts) and its length, then ⋯
 * (the places it can go, under it) and × (off the list). Not a task: no tick box and no start.
 */
function LooseLine(props: {
  t: SuggestedTask
  list: string
  b: Board
  rooms: readonly Room[]
  busy: boolean
  onPlace: (where: Where) => void
  onTakeOff: () => void
}): ReactElement {
  const { t, list, b, rooms, busy } = props
  const drag = useDrag()
  const [open, setOpen] = useState(false)
  const lifted = drag?.dragging?.loose?.list === list && drag.dragging.loose.n === t.n
  const tomorrow = addDays(b.day, 1)
  return (
    <li
      data-n={t.n}
      data-lifted={lifted ? '' : undefined}
      onPointerDown={
        // While a row of the list is being placed, none lifts.
        drag === null || busy
          ? undefined
          : (e) => {
              drag.lift({ list, n: t.n, title: t.title }, e)
            }
      }
      style={{ borderBottom: '1px solid var(--wb-card-border)', opacity: lifted ? 0.45 : 1 }}
    >
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '3px minmax(0, 1fr) auto',
          columnGap: 8,
          alignItems: 'center',
          minHeight: 32,
        }}
      >
        <span aria-hidden style={{ ...bar(areaColor(b.areas, t.areaId)), margin: '6px 0' }} />
        <span
          title={t.title}
          style={{ ...ellipsis, fontSize: 13, cursor: drag === null ? 'auto' : 'grab' }}
        >
          {t.title}
        </span>
        <span style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
          {t.minutes !== null && (
            <span style={{ ...muted, fontSize: 11, whiteSpace: 'nowrap', marginRight: 4 }}>
              <Num>{t.minutes}</Num> min
            </span>
          )}
          <Button
            style={{ ...quiet, ...iconButton }}
            aria-label={`Place ${t.title}`}
            aria-expanded={open}
            title="Put it on a day, in the Backlog or in a room"
            disabled={busy}
            onClick={() => {
              setOpen(!open)
            }}
          >
            ⋯
          </Button>
          <Button
            style={{ ...quiet, ...iconButton }}
            aria-label={`Take ${t.title} off the list`}
            title="Takes it off this list. Nothing is added."
            disabled={busy}
            onClick={props.onTakeOff}
          >
            ×
          </Button>
        </span>
      </div>
      {open && (
        <div
          role="group"
          aria-label={`Place ${t.title}`}
          data-task-more=""
          style={{ ...stack(6), padding: '2px 0 10px 11px' }}
        >
          <div style={{ ...buttons, gap: 6 }}>
            <span style={placeLabel}>Put on</span>
            <Button
              style={quiet}
              disabled={busy}
              onClick={() => {
                props.onPlace({})
              }}
            >
              Today
            </Button>
            <Button
              style={quiet}
              disabled={busy}
              onClick={() => {
                props.onPlace({ day: tomorrow })
              }}
            >
              Tomorrow
            </Button>
            <input
              type="date"
              aria-label={`Put ${t.title} on a day`}
              min={b.day}
              disabled={busy}
              onChange={(e) => {
                const day = pickedDay(e.currentTarget.value, b.day)
                if (day !== null) props.onPlace({ day })
              }}
              style={{ ...field, padding: '2px 6px', fontSize: 12, colorScheme: 'dark' }}
            />
            <Button
              style={backlogMove}
              disabled={busy}
              onClick={() => {
                props.onPlace({ day: null })
              }}
            >
              Backlog
            </Button>
          </div>
          {rooms.length > 0 && (
            <div style={{ ...buttons, gap: 6 }}>
              <span style={placeLabel}>In a room</span>
              {rooms.map((r) => (
                <Button
                  key={r.id}
                  style={quiet}
                  disabled={busy}
                  title={`In the Backlog, in ${r.name}`}
                  onClick={() => {
                    props.onPlace({ day: null, room: r.id })
                  }}
                >
                  {r.name}
                </Button>
              ))}
            </div>
          )}
        </div>
      )}
    </li>
  )
}
