// A room's kept photos (ADR-0057): the thumbnail the photo fold and the rooms share, and a room's
// photos newest first, each a thumbnail with its date and its one line on what it showed. A
// picture is read (todo.roomPhoto) only when its row is on screen, never up front; a press on it
// shows it larger. Each photo can be moved to another room (todo.placeRoomPhoto) or deleted for
// good after one confirm (todo.removeRoomPhoto), the one place this body uses red. A room's list
// pages by offset (usePagedPhotos), so every photo can be reached, however many there are.
import { useAction, useCore, useQuery } from '@silas/sdk/react'
import { Button, Num, useFocusRing } from '@silas/ui'
import { useEffect, useState, type CSSProperties, type ReactElement } from 'react'
import {
  board,
  MAX_ROOM_PHOTOS_READ,
  placeRoomPhoto,
  removeRoomPhoto,
  roomPhoto,
  roomPhotos,
  updated,
  type Room,
  type RoomPhoto,
} from '../contract.ts'
import { select } from './list.tsx'
import { plain } from './panel-shared.tsx'
import { alertLine, buttons, muted, plainList, quiet, secondary, stack } from './styles.ts'
import { daysBetween, pastDayWords } from './time.ts'

/** How many photos a room shows at first, and how many more each "Show more" adds. */
export const PHOTO_PAGE = 12

const dataUrl = (img: { type: string; data: string }) => `data:${img.type};base64,${img.data}`

/** "3 days ago", "Yesterday", "Feb 10", with its number in the number face. */
export function PastDay(props: { day: string; today: string; lead?: boolean }): ReactElement {
  const words = pastDayWords(props.day, props.today)
  const n = daysBetween(props.day, props.today)
  if (n > 1 && n < 7) {
    return (
      <>
        <Num>{n}</Num> days ago
      </>
    )
  }
  if (n <= 1) {
    return <>{props.lead === true ? words.charAt(0).toUpperCase() + words.slice(1) : words}</>
  }
  return <Num>{words}</Num>
}

/** A kept photo, square and cropped; a quiet block of the same size until it has loaded. */
export function PhotoThumb(props: { id: string; size: number; alt: string }): ReactElement {
  const img = useQuery(roomPhoto, { id: props.id })
  const style: CSSProperties = {
    display: 'block',
    width: props.size,
    height: props.size,
    flex: 'none',
    borderRadius: 8,
    objectFit: 'cover',
    background: 'var(--wb-track)',
  }
  return img.data === undefined ? (
    <span aria-hidden style={style} data-thumb-loading="" />
  ) : (
    <img src={dataUrl(img.data)} alt={props.alt} style={style} />
  )
}

/** A kept photo the body's width, whole. */
function PhotoLarge(props: { id: string; alt: string }): ReactElement {
  const img = useQuery(roomPhoto, { id: props.id })
  return img.data === undefined ? (
    <div aria-hidden style={{ height: 160, borderRadius: 8, background: 'var(--wb-track)' }} />
  ) : (
    <img
      src={dataUrl(img.data)}
      alt={props.alt}
      style={{
        display: 'block',
        width: '100%',
        maxHeight: 320,
        objectFit: 'contain',
        borderRadius: 8,
        background: 'var(--wb-track)',
      }}
    />
  )
}

/** The pages read after the first, and the read of the first page they follow. */
interface Rest {
  at: number
  rows: RoomPhoto[]
  total: number
}

/** One room's photos (`room` null: those in no room), newest first, as paged so far. */
export interface PagedPhotos {
  /** False until the first page has been read. */
  ready: boolean
  failed: boolean
  shown: RoomPhoto[]
  total: number
  /** The next page, while there are more than shown; undefined when there are none. */
  more: (() => void) | undefined
  reading: boolean
}

/**
 * A room's photos, a page at a time by offset. The first page is a query, read again on every
 * todo.updated and after a move or a delete; the pages after it are kept here, against the read
 * of the first page they followed. When the first page is read again, they are read again from
 * where it ends, as many as were shown, so the list never shows a gap or a repeat.
 */
/** `count` of a room's photos from `offset`, in reads of at most MAX_ROOM_PHOTOS_READ. */
async function readPhotos(
  client: ReturnType<typeof useCore>,
  room: string | null,
  offset: number,
  count: number,
): Promise<{ rows: RoomPhoto[]; total: number }> {
  const rows: RoomPhoto[] = []
  let total = 0
  while (rows.length < count) {
    const got = await client.call(roomPhotos, {
      room,
      offset: offset + rows.length,
      limit: Math.min(MAX_ROOM_PHOTOS_READ, count - rows.length),
    })
    rows.push(...got.photos)
    total = got.total
    if (got.photos.length === 0 || offset + rows.length >= total) break
  }
  return { rows, total }
}

export function usePagedPhotos(room: string | null): PagedPhotos {
  const client = useCore()
  const first = useQuery(
    roomPhotos,
    { room, limit: PHOTO_PAGE, offset: 0 },
    { refreshOn: [updated] },
  )
  const [rest, setRest] = useState<Rest | null>(null)
  const [reading, setReading] = useState(false)
  const at = first.dataUpdatedAt
  const head = first.data?.photos ?? []
  const current = rest !== null && rest.at === at ? rest : null
  const seen = new Set(head.map((p) => p.id))
  const shown = [...head, ...(current?.rows ?? []).filter((p) => !seen.has(p.id))]
  const total = current?.total ?? first.data?.total ?? 0

  // The first page was read again: read the rest again from where it now ends, as many as were
  // shown. Until then only the first page shows.
  const count = rest?.rows.length ?? 0
  const stale = count > 0 && rest?.at !== at && first.data !== undefined
  const from = head.length
  useEffect(() => {
    if (!stale) return
    let gone = false
    void readPhotos(client, room, from, count)
      .then((got) => {
        if (!gone) setRest({ at, ...got })
      })
      .catch(() => {
        if (!gone) setRest(null)
      })
    return () => {
      gone = true
    }
  }, [stale, at, from, count, room, client])

  const more =
    first.data === undefined || shown.length >= total
      ? undefined
      : () => {
          const before = current?.rows ?? []
          setReading(true)
          void readPhotos(client, room, shown.length, PHOTO_PAGE)
            .then((got) => {
              setRest({ at, rows: [...before, ...got.rows], total: got.total })
              setReading(false)
            })
            .catch(() => {
              setReading(false)
            })
        }
  return {
    ready: first.data !== undefined,
    failed: first.isError,
    shown,
    total,
    more,
    reading: reading || stale,
  }
}

/** A room's photos as rows, with "Show more" while there are more than shown. */
export function PhotoRows(props: {
  paged: PagedPhotos
  rooms: readonly Room[]
  today: string
}): ReactElement {
  const { paged } = props
  return (
    <div style={stack(6)}>
      <ul style={{ ...plainList, ...stack(10) }} aria-label="Photos">
        {paged.shown.map((p) => (
          <PhotoRow key={p.id} p={p} rooms={props.rooms} today={props.today} />
        ))}
      </ul>
      {paged.more !== undefined && (
        <span>
          <Button style={quiet} disabled={paged.reading} onClick={paged.more}>
            {paged.reading ? 'Loading…' : 'Show more'}
          </Button>
        </span>
      )}
    </div>
  )
}

/** A room's photos once its "Photos" is pressed: read then, not before. */
export function RoomPhotosShown(props: {
  room: string
  rooms: readonly Room[]
  today: string
}): ReactElement {
  const paged = usePagedPhotos(props.room)
  if (!paged.ready) {
    return <p style={muted}>{paged.failed ? "Couldn't read the photos." : 'Loading…'}</p>
  }
  return <PhotoRows paged={paged} rooms={props.rooms} today={props.today} />
}

function PhotoRow(props: { p: RoomPhoto; rooms: readonly Room[]; today: string }): ReactElement {
  const { p, rooms, today } = props
  const [big, setBig] = useState(false)
  const [sure, setSure] = useState(false)
  const ring = useFocusRing()
  const placing = useAction(placeRoomPhoto, { invalidates: [roomPhotos, board] })
  const removing = useAction(removeRoomPhoto, { invalidates: [roomPhotos, board] })
  const when = pastDayWords(p.day, today)
  const busy = placing.isPending || removing.isPending
  const failed = placing.error ?? removing.error
  const ordered = [...rooms].sort((x, y) => x.sort - y.sort)
  return (
    <li data-photo={p.id} style={stack(6)}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, minWidth: 0 }}>
        <button
          type="button"
          aria-expanded={big}
          aria-label={`Show the photo from ${when} ${big ? 'smaller' : 'bigger'}`}
          onClick={() => {
            setBig(!big)
          }}
          {...ring.focus}
          style={{ ...plain, borderRadius: 8, flex: 'none', ...ring.ring }}
        >
          <PhotoThumb id={p.id} size={56} alt={`Photo from ${when}`} />
        </button>
        <div style={{ ...stack(4), flex: 1 }}>
          <span style={secondary} data-photo-day="">
            <PastDay day={p.day} today={today} lead />
          </span>
          {p.summary !== '' && (
            <span style={{ ...muted, overflowWrap: 'anywhere' }}>{p.summary}</span>
          )}
          <span style={buttons}>
            {ordered.length > 0 && (
              <select
                aria-label={`Room for the photo from ${when}`}
                value={p.roomId ?? ''}
                disabled={busy}
                onChange={(e) => {
                  const room = e.currentTarget.value
                  placing.mutate({ id: p.id, room: room === '' ? null : room })
                }}
                style={{ ...select, padding: '2px 6px', fontSize: 12 }}
              >
                <option value="">No room</option>
                {ordered.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            )}
            {sure ? (
              <>
                <span style={muted}>Delete this photo for good?</span>
                <Button
                  style={{ ...quiet, color: 'var(--wb-tone-bad)' }}
                  disabled={busy}
                  onClick={() => {
                    removing.mutate({ id: p.id })
                  }}
                >
                  Yes, delete it
                </Button>
                <Button
                  style={quiet}
                  autoFocus
                  disabled={busy}
                  onClick={() => {
                    setSure(false)
                  }}
                >
                  Keep it
                </Button>
              </>
            ) : (
              <Button
                style={quiet}
                aria-label={`Delete the photo from ${when}`}
                disabled={busy}
                onClick={() => {
                  setSure(true)
                }}
              >
                Delete
              </Button>
            )}
          </span>
        </div>
      </div>
      {big && <PhotoLarge id={p.id} alt={`Photo from ${when}`} />}
      {failed !== null && (
        <p role="alert" style={alertLine}>
          {failed.message}
        </p>
      )}
    </li>
  )
}
