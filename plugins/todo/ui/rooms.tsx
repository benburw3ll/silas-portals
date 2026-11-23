// The rooms (ADR-0055 point 8, #1097): one fold, closed until pressed. With no rooms yet, the
// set-up step: one box, a room per line, and Save rooms (todo.setRooms), once. With rooms, every
// open task grouped by room in the owner's order, "No room" last as its heading and count, its
// rows one "Show" away (they are the rest of the list, shown above); a room's heading has its open
// count and, when it is quiet, one muted plain line ("Nothing done in 16 days"), never red and
// never a count of what was missed. Rows are the day's own rows; one not on today says where it
// is planned ("Thursday", "Backlog") beside its start. "Edit rooms" opens the same box.
// A room with kept photos (ADR-0057) says how many and when the last was taken, and its "Photos"
// opens them newest first (ui/room-photos.tsx), read only then. Photos in no room get a small
// group of their own after the rooms, hidden while there are none, so they can be placed or deleted.
import { Button, Num } from '@silas/ui'
import { useState, type CSSProperties } from 'react'
import {
  MAX_ROOM_PHOTOS_READ,
  MAX_ROOMS,
  setRooms,
  type Board,
  type Room,
  type Task,
} from '../contract.ts'
import { useChange } from './hooks.ts'
import { Fold, TaskRow, type RowPlace } from './list.tsx'
import { PastDay, PHOTO_PAGE, PhotoRows, RoomPhotosShown, useRoomPhotos } from './room-photos.tsx'
import { alertLine, buttons, field, heading, muted, plainList, quiet, stack } from './styles.ts'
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

const box: CSSProperties = { ...field, minHeight: 96, resize: 'vertical', lineHeight: 1.5 }

/** The Rooms fold, for the body's folds. */
export function RoomsFold({ b }: { b: Board }) {
  return (
    <Fold label="Rooms" count={b.rooms.length === 0 ? undefined : b.rooms.length}>
      {() => <RoomsPanel b={b} />}
    </Fold>
  )
}

function RoomsPanel({ b }: { b: Board }) {
  const [editing, setEditing] = useState(false)
  if (editing) {
    return (
      <RoomsSetup
        rooms={b.rooms}
        onDone={() => {
          setEditing(false)
        }}
      />
    )
  }
  if (b.rooms.length === 0) {
    return (
      <div style={stack(14)}>
        <RoomsSetup rooms={b.rooms} onDone={undefined} />
        <LoosePhotos b={b} />
      </div>
    )
  }
  const open = b.tasks.filter((t) => t.status === 'open')
  const ordered = [...b.rooms].sort((x, y) => x.sort - y.sort)
  const known = new Set(ordered.map((r) => r.id))
  const loose = open.filter((t) => t.roomId === null || !known.has(t.roomId))
  return (
    <div style={stack(14)} data-rooms="">
      {ordered.map((r) => (
        <RoomGroup key={r.id} room={r} tasks={open.filter((t) => t.roomId === r.id)} b={b} />
      ))}
      {loose.length > 0 && <RoomGroup room={null} tasks={loose} b={b} />}
      <LoosePhotos b={b} />
      <span>
        <Button
          style={quiet}
          onClick={() => {
            setEditing(true)
          }}
        >
          Edit rooms
        </Button>
      </span>
    </div>
  )
}

/**
 * One room's heading and its open tasks; `room` null is the tasks in no room. Those are most of
 * the list, which the day and the Backlog show already, so they stay behind a "Show" (#1111).
 */
function RoomGroup(props: { room: Room | null; tasks: readonly Task[]; b: Board }) {
  const { room, tasks, b } = props
  const name = room?.name ?? 'No room'
  const [shown, setShown] = useState(room !== null)
  const [photosShown, setPhotosShown] = useState(false)
  const photos = room?.photos ?? 0
  return (
    <section aria-label={name} data-room={room?.id ?? ''} style={stack(4)}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
        <h3 style={{ ...heading, margin: 0 }}>
          <span>{name}</span>
          <span>
            <Num>{room?.open ?? tasks.length}</Num>
          </span>
        </h3>
        {room === null && (
          <Button
            style={{ ...quiet, marginLeft: 'auto' }}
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
            style={{ ...quiet, marginLeft: 'auto' }}
            aria-expanded={photosShown}
            aria-label={`${photosShown ? 'Hide' : 'Show'} the photos of ${name}`}
            onClick={() => {
              setPhotosShown(!photosShown)
            }}
          >
            {photosShown ? 'Hide photos' : 'Photos'}
          </Button>
        )}
      </div>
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
    </section>
  )
}

/**
 * The photos in no room (none was named, or their room was removed): a heading with their count,
 * the rows one "Show" away, so they can be placed or deleted. Nothing at all while there are none.
 */
function LoosePhotos({ b }: { b: Board }) {
  const [limit, setLimit] = useState(PHOTO_PAGE)
  const [shown, setShown] = useState(false)
  const q = useRoomPhotos(null, limit)
  const total = q.data?.total ?? 0
  if (q.data === undefined || total === 0) return null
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
      {shown && (
        <PhotoRows
          photos={q.data.photos}
          total={total}
          rooms={b.rooms}
          today={b.day}
          onMore={
            limit >= MAX_ROOM_PHOTOS_READ
              ? undefined
              : () => {
                  setLimit(Math.min(MAX_ROOM_PHOTOS_READ, limit + PHOTO_PAGE))
                }
          }
        />
      )}
    </section>
  )
}

/** The set-up step: a room per line, saved in one press. Also "Edit rooms", with the list in it. */
function RoomsSetup(props: { rooms: readonly Room[]; onDone: (() => void) | undefined }) {
  const [text, setText] = useState(props.rooms.map((r) => r.name).join('\n'))
  const saving = useChange(setRooms)
  const names = text
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l !== '')
  return (
    <div style={stack(8)} data-rooms-setup="">
      <p style={muted}>
        {props.rooms.length === 0
          ? 'Type the rooms of your home once, one per line. Tasks can then sit in a room.'
          : 'One room per line. A room left out is removed; its tasks stay, in no room.'}
      </p>
      <textarea
        aria-label="Rooms, one per line"
        placeholder={'Example Room\nExample Hall'}
        value={text}
        disabled={saving.isPending}
        onChange={(e) => {
          setText(e.currentTarget.value)
        }}
        style={box}
      />
      <span style={buttons}>
        <Button
          disabled={saving.isPending || (names.length === 0 && props.rooms.length === 0)}
          onClick={() => {
            saving.mutate(
              { rooms: names.slice(0, MAX_ROOMS) },
              { onSuccess: () => props.onDone?.() },
            )
          }}
        >
          {saving.isPending ? 'Saving…' : 'Save rooms'}
        </Button>
        {props.onDone !== undefined && (
          <Button style={quiet} disabled={saving.isPending} onClick={props.onDone}>
            Cancel
          </Button>
        )}
      </span>
      {saving.error !== null && (
        <p role="alert" style={alertLine}>
          {saving.error.message}
        </p>
      )}
    </div>
  )
}
