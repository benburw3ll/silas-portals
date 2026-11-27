// The rooms and their photos (ADR-0055 point 8, ADR-0057, #1097, #1314): one fold, closed until
// pressed. A room is added from one field at the foot ("Add"), one at a time. Every open task is
// grouped by room in the owner's order, "No room" last as its heading and count, its rows one
// "Show" away (they are the rest of the list, shown above). A room's heading has its open count
// and, when it is quiet, one muted plain line ("Nothing done in 16 days"), never red and never a
// count of what was missed. Rows are the day's own rows; one not on today says where it is
// planned ("Thursday", "Backlog") beside its start. Under its rows a room has the three things the
// owner does with it: "Add a task here" (a quick line, added in that room), "Put tasks here" (the
// open tasks in no room, each one tick away from this room) and "Photo to list" (the photo step
// with this room chosen, ui/photo.tsx). "Remove" asks once: the room's tasks and photos stay, in
// no room. A room with kept photos says how many and when the last was taken, and its "Photos"
// opens them newest first (ui/room-photos.tsx), read only then. Photos in no room get a small
// group of their own after the rooms, hidden while there are none. With no room yet, the fold
// says what a room is for and still offers "Photo to list".
import { Button, Num } from '@silas/ui'
import { useState, type CSSProperties, type SyntheticEvent } from 'react'
import {
  add,
  MAX_ROOM_NAME_CHARS,
  MAX_ROOMS,
  MAX_TITLE_CHARS,
  setRooms,
  update,
  type Board,
  type Room,
  type Task,
} from '../contract.ts'
import { addInput } from './add.tsx'
import { useChange } from './hooks.ts'
import { Fold, TaskRow, type RowPlace } from './list.tsx'
import { PhotoPanel } from './photo.tsx'
import { PastDay, PhotoRows, RoomPhotosShown, usePagedPhotos } from './room-photos.tsx'
import {
  alertLine,
  buttons,
  ellipsis,
  field,
  heading,
  muted,
  plainList,
  quiet,
  secondary,
  stack,
} from './styles.ts'
import { addDays, dateWords, dayName } from './time.ts'

/** Where a row sits, for the moves that make sense on it. */
const placeOf = (t: Task, b: Board): RowPlace =>
  t.day === null ? 'backlog' : t.day <= b.day ? 'today' : 'day'

/**
 * A room mixes today, days to come and the Backlog, so a row not on today says where it is:
 * "Backlog", "Tomorrow", "Thursday" within the week, else its date. Today's rows say nothing.
 */
export function whenOf(t: Task, today: string): string | undefined {
  if (t.day === null) return 'Backlog'
  if (t.day <= today) return undefined
  return t.day < addDays(today, 7) ? dayName(t.day, today) : dateWords(t.day)
}

/** The rooms in the owner's order. */
const inOrder = (rooms: readonly Room[]) => [...rooms].sort((x, y) => x.sort - y.sort)

/** The Rooms fold, for the body's folds. */
export function RoomsFold({ b }: { b: Board }) {
  return (
    <Fold label="Rooms and photos" count={b.rooms.length === 0 ? undefined : b.rooms.length}>
      {() => <RoomsPanel b={b} />}
    </Fold>
  )
}

function RoomsPanel({ b }: { b: Board }) {
  const open = b.tasks.filter((t) => t.status === 'open')
  const ordered = inOrder(b.rooms)
  const known = new Set(ordered.map((r) => r.id))
  const loose = open.filter((t) => t.roomId === null || !known.has(t.roomId))
  return (
    <div style={stack(14)} data-rooms="">
      {ordered.length === 0 && (
        <p style={muted}>
          A room is where a task is, beside its category. Add one, then put tasks and photos in it.
        </p>
      )}
      {ordered.map((r) => (
        <RoomGroup
          key={r.id}
          room={r}
          tasks={open.filter((t) => t.roomId === r.id)}
          loose={loose}
          b={b}
        />
      ))}
      {ordered.length > 0 && loose.length > 0 && (
        <RoomGroup room={null} tasks={loose} loose={[]} b={b} />
      )}
      <LoosePhotos b={b} />
      <AddRoom rooms={ordered} />
      {ordered.length === 0 && <NoRoomPhoto b={b} />}
    </div>
  )
}

/** What a room's foot has open: one at a time. */
type Open = 'add' | 'put' | 'photo' | 'remove' | null

/**
 * One room's heading, its open tasks and what the owner does with it; `room` null is the tasks in
 * no room. Those are most of the list, which the day and the Backlog show already, so they stay
 * behind a "Show" (#1111). `loose` is the open tasks in no room, for "Put tasks here".
 */
function RoomGroup(props: {
  room: Room | null
  tasks: readonly Task[]
  loose: readonly Task[]
  b: Board
}) {
  const { room, tasks, loose, b } = props
  const name = room?.name ?? 'No room'
  const [shown, setShown] = useState(room !== null)
  const [photosShown, setPhotosShown] = useState(false)
  const [open, setOpen] = useState<Open>(null)
  const photos = room?.photos ?? 0
  const toggle = (which: Exclude<Open, null>) => {
    setOpen(open === which ? null : which)
  }
  const close = () => {
    setOpen(null)
  }
  return (
    <section aria-label={name} data-room={room?.id ?? ''} style={stack(4)}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
        <h3 style={{ ...heading, margin: 0 }}>
          <span>{name}</span>
          <span>
            <Num>{room?.open ?? tasks.length}</Num>
          </span>
        </h3>
        <span style={{ display: 'flex', gap: 2, marginLeft: 'auto' }}>
          {room === null && (
            <Button
              style={quiet}
              aria-expanded={shown}
              aria-label={shown ? 'Hide the tasks in no room' : 'Show the tasks in no room'}
              onClick={() => {
                setShown(!shown)
              }}
            >
              {shown ? 'Hide' : 'Show'}
            </Button>
          )}
          {room !== null && photos > 0 && (
            <Button
              style={quiet}
              aria-expanded={photosShown}
              aria-label={`${photosShown ? 'Hide' : 'Show'} the photos of ${name}`}
              onClick={() => {
                setPhotosShown(!photosShown)
              }}
            >
              {photosShown ? 'Hide photos' : 'Photos'}
            </Button>
          )}
          {room !== null && (
            <Button
              style={quiet}
              aria-expanded={open === 'remove'}
              aria-label={`Remove ${name}`}
              onClick={() => {
                toggle('remove')
              }}
            >
              Remove
            </Button>
          )}
        </span>
      </div>
      {room !== null && open === 'remove' && (
        <RemoveRoom room={room} rooms={b.rooms} onDone={close} />
      )}
      {room?.quiet === true && (
        <p style={muted} data-quiet="">
          Nothing done in <Num>{room.quietDays}</Num> {room.quietDays === 1 ? 'day' : 'days'}
        </p>
      )}
      {room !== null && photos > 0 && (
        <p style={muted} data-photos="">
          <Num>{photos}</Num> {photos === 1 ? 'photo' : 'photos'}
          {room.lastPhotoDay !== null && (
            <>
              {' · last taken '}
              <PastDay day={room.lastPhotoDay} today={b.day} />
            </>
          )}
        </p>
      )}
      {room !== null && photosShown && (
        <RoomPhotosShown room={room.id} rooms={b.rooms} today={b.day} />
      )}
      {!shown ? null : tasks.length === 0 ? (
        <p style={muted}>Nothing open here.</p>
      ) : (
        <ul style={plainList}>
          {tasks.map((t) => (
            <TaskRow
              key={t.id}
              t={t}
              b={b}
              place={placeOf(t, b)}
              compact={t.carried}
              when={whenOf(t, b.day)}
            />
          ))}
        </ul>
      )}
      {room !== null && (
        <>
          <span style={{ ...buttons, gap: 2 }} data-room-moves="">
            <Button
              style={quiet}
              aria-expanded={open === 'add'}
              aria-label={`Add a task in ${name}`}
              onClick={() => {
                toggle('add')
              }}
            >
              + Add a task here
            </Button>
            {loose.length > 0 && (
              <Button
                style={quiet}
                aria-expanded={open === 'put'}
                aria-label={`Put tasks in ${name}`}
                title="Pick from the tasks that are in no room yet."
                onClick={() => {
                  toggle('put')
                }}
              >
                Put tasks here
              </Button>
            )}
            <Button
              style={quiet}
              aria-expanded={open === 'photo'}
              aria-label={`Photo to list for ${name}`}
              title="A photo of this room becomes a list of small tasks."
              onClick={() => {
                toggle('photo')
              }}
            >
              Photo to list
            </Button>
          </span>
          {open === 'add' && <RoomAdd b={b} room={room} onClose={close} />}
          {/* Gone with its last task: nothing is left to put here. */}
          {open === 'put' && loose.length > 0 && <PutHere room={room} loose={loose} />}
          {open === 'photo' && (
            <PhotoPanel areas={b.areas} rooms={b.rooms} room={room.id} onDone={close} />
          )}
        </>
      )}
    </section>
  )
}

/** "Add a task here": the quick line, added in this room (on today unless it names a day). */
function RoomAdd(props: { b: Board; room: Room; onClose: () => void }) {
  const { b, room } = props
  const [text, setText] = useState('')
  const [said, setSaid] = useState<string | null>(null)
  const adding = useChange(add)
  const input = addInput(text, b, b.day)
  const submit = (e: SyntheticEvent) => {
    e.preventDefault()
    if (input === null) return
    const line = text
    setText('')
    setSaid(null)
    adding
      .mutateAsync({ ...input, room: room.id })
      .then((t) => {
        if (t.already) setSaid(`"${t.title}" is already on the list.`)
      })
      .catch(() => {
        setText((now) => (now === '' ? line : now))
      })
  }
  return (
    <form aria-label={`Add a task in ${room.name}`} onSubmit={submit} style={stack(4)}>
      <input
        // The owner pressed "Add a task here": the field takes the keys it was asked for.
        autoFocus
        aria-label={`New task in ${room.name}`}
        placeholder="Task · 25m #area"
        autoComplete="off"
        maxLength={MAX_TITLE_CHARS + 60}
        value={text}
        onChange={(e) => {
          setText(e.currentTarget.value)
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return
          e.preventDefault()
          props.onClose()
        }}
        style={field}
      />
      {said !== null && (
        <p role="status" style={muted}>
          {said}
        </p>
      )}
      {adding.error !== null && (
        <p role="alert" style={alertLine}>
          {adding.error.message}
        </p>
      )}
    </form>
  )
}

const tick: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '16px minmax(0, 1fr)',
  columnGap: 8,
  alignItems: 'center',
  width: '100%',
  minHeight: 28,
  padding: '2px 6px',
  border: 'none',
  borderRadius: 6,
  background: 'transparent',
  color: 'var(--wb-text-secondary)',
  font: 'inherit',
  fontSize: 13,
  textAlign: 'left',
  cursor: 'pointer',
}
const tickBox: CSSProperties = {
  width: 16,
  height: 16,
  boxSizing: 'border-box',
  borderRadius: 4,
  border: '1.5px solid var(--wb-text-muted)',
}

/** "Put tasks here": the open tasks in no room; a tick puts that one in this room. */
function PutHere({ room, loose }: { room: Room; loose: readonly Task[] }) {
  const moving = useChange(update)
  return (
    <div style={stack(2)} data-put-here="">
      <p style={muted}>In no room yet. Tick one to put it in {room.name}.</p>
      <ul style={plainList}>
        {loose.map((t) => (
          <li key={t.id}>
            <button
              type="button"
              role="checkbox"
              aria-checked={false}
              aria-label={`Put ${t.title} in ${room.name}`}
              disabled={moving.isPending}
              style={tick}
              onClick={() => {
                moving.mutate({ id: t.id, room: room.id })
              }}
            >
              <span aria-hidden style={tickBox} />
              <span style={ellipsis}>{t.title}</span>
            </button>
          </li>
        ))}
      </ul>
      {moving.error !== null && (
        <p role="alert" style={alertLine}>
          {moving.error.message}
        </p>
      )}
    </div>
  )
}

/** "Remove": asked once. The room's tasks and photos stay, in no room. */
function RemoveRoom(props: { room: Room; rooms: readonly Room[]; onDone: () => void }) {
  const { room } = props
  const saving = useChange(setRooms)
  const rest = inOrder(props.rooms)
    .filter((r) => r.id !== room.id)
    .map((r) => r.name)
  return (
    <div style={{ ...buttons, gap: 6 }} data-room-remove="">
      <span style={{ ...secondary, overflowWrap: 'anywhere', minWidth: 0 }}>
        Remove {room.name}? Its tasks and photos stay, in no room.
      </span>
      <Button
        disabled={saving.isPending}
        onClick={() => {
          saving.mutate({ rooms: rest })
        }}
      >
        Remove
      </Button>
      <Button style={quiet} disabled={saving.isPending} onClick={props.onDone}>
        Keep
      </Button>
      {saving.error !== null && (
        <p role="alert" style={alertLine}>
          {saving.error.message}
        </p>
      )}
    </div>
  )
}

/** One field and "Add": a room at a time, at the end of the owner's list. */
function AddRoom({ rooms }: { rooms: readonly Room[] }) {
  const [name, setName] = useState('')
  const saving = useChange(setRooms)
  const typed = name.replace(/\s+/g, ' ').trim()
  const full = rooms.length >= MAX_ROOMS
  return (
    <form
      aria-label="Add a room"
      data-room-add=""
      style={stack(4)}
      onSubmit={(e) => {
        e.preventDefault()
        if (typed === '' || full) return
        saving.mutate(
          { rooms: [...rooms.map((r) => r.name), typed] },
          {
            onSuccess: () => {
              setName('')
            },
          },
        )
      }}
    >
      <span style={{ display: 'flex', gap: 6, minWidth: 0 }}>
        <input
          type="text"
          aria-label="New room name"
          placeholder="New room, such as Kitchen"
          autoComplete="off"
          maxLength={MAX_ROOM_NAME_CHARS}
          value={name}
          disabled={full || saving.isPending}
          onChange={(e) => {
            setName(e.currentTarget.value)
          }}
          style={{ ...field, flex: 1 }}
        />
        <Button type="submit" disabled={typed === '' || full || saving.isPending}>
          {saving.isPending ? 'Adding…' : 'Add'}
        </Button>
      </span>
      {full && (
        <p style={muted}>
          That's <Num>{MAX_ROOMS}</Num> rooms, the most there can be.
        </p>
      )}
      {saving.error !== null && (
        <p role="alert" style={alertLine}>
          {saving.error.message}
        </p>
      )}
    </form>
  )
}

/** With no room yet, a photo still makes a list: the photo step, in no room. */
function NoRoomPhoto({ b }: { b: Board }) {
  const [shown, setShown] = useState(false)
  return (
    <div style={stack(8)}>
      <span>
        <Button
          style={quiet}
          aria-expanded={shown}
          title="A photo becomes a list of small tasks."
          onClick={() => {
            setShown(!shown)
          }}
        >
          Photo to list
        </Button>
      </span>
      {shown && (
        <PhotoPanel
          areas={b.areas}
          rooms={b.rooms}
          onDone={() => {
            setShown(false)
          }}
        />
      )}
    </div>
  )
}

/**
 * The photos in no room (none was named, or their room was removed): a heading with their count,
 * the rows one "Show" away, so they can be placed or deleted. Nothing at all while there are none.
 */
function LoosePhotos({ b }: { b: Board }) {
  const [shown, setShown] = useState(false)
  const paged = usePagedPhotos(null)
  const total = paged.total
  if (!paged.ready || total === 0) return null
  return (
    <section aria-label="Photos in no room" data-loose-photos="" style={stack(4)}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
        <h3 style={{ ...heading, margin: 0 }}>
          <span>Photos in no room</span>
          <span>
            <Num>{total}</Num>
          </span>
        </h3>
        <Button
          style={{ ...quiet, marginLeft: 'auto' }}
          aria-expanded={shown}
          aria-label={shown ? 'Hide the photos in no room' : 'Show the photos in no room'}
          onClick={() => {
            setShown(!shown)
          }}
        >
          {shown ? 'Hide' : 'Show'}
        </Button>
      </div>
      {shown && <PhotoRows paged={paged} rooms={b.rooms} today={b.day} />}
    </section>
  )
}
