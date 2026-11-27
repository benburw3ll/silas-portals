// Photo to list (ADR-0057): the same path as a photo sent to the bot. Take, choose or paste a
// photo (a messy room, a pile of mail), say which room it is and ask an optional question, and
// todo.fromPhoto keeps the photo with its room and makes a list of it. The list waits: it is read
// from todo.suggestion when the fold opens and on every todo.updated, so one started in Telegram
// shows here too. It is worked out with no AI: a task dropped or its minutes changed by its own
// number (numbers are never given again, so they may have gaps), a task added by a short line,
// the room set (todo.suggestionEdit). "Add n tasks" adds what is left (todo.suggestionAdd);
// "Start the first one" adds them and starts a short block on the first; "Put these away" closes
// the list unadded. The photo is downsized here before it goes.
import { useAction, useQuery } from '@silas/sdk/react'
import { Button, Num } from '@silas/ui'
import { useEffect, useRef, useState, type ReactElement } from 'react'
import {
  BLOCK_PRESETS,
  board,
  days,
  fromPhoto,
  MAX_SUGGESTED_TASKS,
  MAX_TITLE_CHARS,
  roomPhotos,
  start,
  suggestion,
  suggestionAdd,
  suggestionEdit,
  updated,
  type Area,
  type PhotoAdvice,
  type Room,
  type SuggestedTask,
} from '../contract.ts'
import { useBoard } from './hooks.ts'
import { select } from './list.tsx'
import { areaColor } from './palette.ts'
import {
  count,
  cut,
  failure,
  field,
  heading,
  list,
  messageOf,
  muted,
  quiet,
  row,
  Square,
  text,
} from './panel-shared.tsx'
import { firstImage, preparePhoto } from './panel-photo.ts'
import { PhotoThumb } from './room-photos.tsx'

/** A first block on a photo's task is a short one. */
const FIRST_BLOCK = 10

/** The one line on what happens to the photo and the list. */
export const KEPT_LINE =
  'The photo is kept with its room until you delete it. Nothing goes on your list until you add it.'

/** A chosen photo with its preview URL; none where the DOM can't make one (a test's). */
const withPreview = (file: File) => ({
  file,
  url: typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : null,
})

/** The rooms in the owner's order. */
const inOrder = (rooms: readonly Room[]) => [...rooms].sort((x, y) => x.sort - y.sort)

/** A room pick: "No room", then the owner's rooms. */
function RoomPick(props: {
  rooms: readonly Room[]
  value: string
  label: string
  disabled: boolean
  onChange: (room: string) => void
}): ReactElement {
  return (
    <select
      aria-label={props.label}
      value={props.value}
      disabled={props.disabled}
      onChange={(e) => {
        props.onChange(e.currentTarget.value)
      }}
      style={{ ...select, padding: '4px 6px', fontSize: 12 }}
    >
      <option value="">No room</option>
      {inOrder(props.rooms).map((r) => (
        <option key={r.id} value={r.id}>
          {r.name}
        </option>
      ))}
    </select>
  )
}

export function PhotoPanel(props: {
  areas: Area[]
  rooms: readonly Room[]
  /** The room the photo step starts with: the one it was opened from (ui/rooms.tsx). */
  room?: string
  onDone: () => void
}): ReactElement {
  const { areas, rooms, onDone } = props
  const [shown, setShown] = useState<ReturnType<typeof withPreview> | null>(null)
  const photo = shown?.file ?? null
  const preview = shown?.url ?? null
  const [question, setQuestion] = useState('')
  const [room, setRoom] = useState(props.room ?? '')
  const [error, setError] = useState<string | null>(null)
  const [preparing, setPreparing] = useState(false)
  // A new photo while a list is open: the list stays kept, and shows again if this is let go.
  const [fresh, setFresh] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const open = useQuery(suggestion, {}, { refreshOn: [updated] })
  const boardRead = useBoard()
  const look = useAction(fromPhoto, { invalidates: [suggestion, board, roomPhotos] })

  // Let the preview's blob URL go when the photo changes or the panel closes.
  useEffect(() => {
    const url = shown?.url ?? null
    return () => {
      if (url !== null) URL.revokeObjectURL(url)
    }
  }, [shown])

  const take = (file: File) => {
    setError(null)
    setFresh(true)
    setShown(withPreview(file))
  }
  const choose = (file: File | null) => {
    if (file === null) {
      setError('That is not a photo. Choose or paste an image.')
      return
    }
    take(file)
  }

  // Ctrl+V anywhere in the window takes a copied image; a paste of text into a field stays text.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const image = firstImage(e.clipboardData?.files ?? null)
      if (image === null) return
      e.preventDefault()
      take(image)
    }
    document.addEventListener('paste', onPaste)
    return () => {
      document.removeEventListener('paste', onPaste)
    }
  }, [])

  const send = async () => {
    if (photo === null) return
    setError(null)
    setPreparing(true)
    try {
      const ready = await preparePhoto(photo)
      if (!ready.ok) {
        setError(ready.error)
        return
      }
      await look.mutateAsync({
        image: ready.image,
        mediaType: ready.mediaType,
        question: question.trim(),
        ...(room === '' ? {} : { room }),
      })
      setShown(null)
      setQuestion('')
      setFresh(false)
    } catch (err) {
      setError(messageOf(err))
      // Claude couldn't be asked, but the photo was kept: its room's count and photos change.
      void boardRead.refetch()
    } finally {
      setPreparing(false)
    }
  }

  const current = open.data?.suggestion ?? null
  const looking = preparing || look.isPending
  const choosing = current === null || fresh
  return (
    <section aria-labelledby="todo-photo-title" style={{ minWidth: 0 }}>
      <h3 id="todo-photo-title" style={heading}>
        Photo to list
      </h3>
      <input
        ref={input}
        type="file"
        accept="image/*"
        capture="environment"
        aria-label="Photo"
        tabIndex={-1}
        style={{ display: 'none' }}
        onChange={(e) => {
          choose(firstImage(e.currentTarget.files))
          // The same file chosen again is still a change.
          e.currentTarget.value = ''
        }}
      />
      {open.isPending ? (
        <p style={muted}>Loading…</p>
      ) : choosing ? (
        <>
          {photo === null ? (
            <div style={row}>
              <Button
                onClick={() => {
                  input.current?.click()
                }}
              >
                Take or choose a photo
              </Button>
              <span style={muted}>Or paste one (Ctrl+V).</span>
            </div>
          ) : (
            <div style={{ display: 'grid', gap: 6, minWidth: 0 }}>
              {preview !== null && (
                <img
                  src={preview}
                  alt="The photo to look at"
                  style={{
                    display: 'block',
                    width: '100%',
                    maxHeight: 180,
                    objectFit: 'contain',
                    borderRadius: 8,
                    background: 'var(--wb-track)',
                  }}
                />
              )}
              <div style={row}>
                <span style={{ ...muted, ...cut, flex: 1 }}>{photo.name}</span>
                <Button
                  style={quiet}
                  disabled={looking}
                  onClick={() => {
                    input.current?.click()
                  }}
                >
                  Change photo
                </Button>
              </div>
              <form
                style={{ display: 'grid', gap: 6, minWidth: 0 }}
                onSubmit={(e) => {
                  e.preventDefault()
                  void send()
                }}
              >
                <div style={row}>
                  <input
                    type="text"
                    aria-label="Your question about the photo (optional)"
                    placeholder="What should I do here?"
                    maxLength={300}
                    value={question}
                    onChange={(e) => {
                      setQuestion(e.currentTarget.value)
                    }}
                    style={{ ...field, flex: '1 1 160px' }}
                  />
                  {rooms.length > 0 && (
                    <RoomPick
                      rooms={rooms}
                      value={room}
                      label="Which room is this?"
                      disabled={looking}
                      onChange={setRoom}
                    />
                  )}
                </div>
                <div style={row} aria-live="polite">
                  <Button type="submit" variant="primary" disabled={looking}>
                    {looking ? 'Looking…' : 'Get tips and tasks'}
                  </Button>
                </div>
              </form>
            </div>
          )}
          <p style={{ ...muted, marginTop: 6 }}>Uses Claude, about 1¢ a photo. {KEPT_LINE}</p>
          {current !== null && (
            <Button
              style={{ ...quiet, marginTop: 4 }}
              disabled={looking}
              onClick={() => {
                setFresh(false)
                setShown(null)
                setError(null)
              }}
            >
              Back to the list
            </Button>
          )}
        </>
      ) : (
        <Worked
          key={current.id}
          advice={current}
          areas={areas}
          rooms={rooms}
          onDone={onDone}
          onAnother={() => {
            setError(null)
            setFresh(true)
          }}
        />
      )}
      {error !== null && (
        <p role="alert" style={{ ...failure, marginTop: 6 }}>
          {error}
        </p>
      )}
    </section>
  )
}

/** The open list, worked out here: the kept photo, its room, the tips and the numbered tasks. */
function Worked(props: {
  advice: PhotoAdvice
  areas: Area[]
  rooms: readonly Room[]
  onDone: () => void
  onAnother: () => void
}): ReactElement {
  const { advice, areas, rooms } = props
  const [line, setLine] = useState('')
  const [error, setError] = useState<string | null>(null)
  const edit = useAction(suggestionEdit, { invalidates: [suggestion, roomPhotos, board] })
  const adding = useAction(suggestionAdd, { invalidates: [suggestion, board, days] })
  const begin = useAction(start, { invalidates: [board, days] })
  const busy = edit.isPending || adding.isPending || begin.isPending
  const n = advice.tasks.length

  /** One change to the list, by its id so it is this list's even if another opens meanwhile. */
  const change = async (
    input: Omit<Parameters<typeof edit.mutateAsync>[0], 'id'>,
  ): Promise<boolean> => {
    setError(null)
    try {
      await edit.mutateAsync({ id: advice.id, ...input })
      return true
    } catch (err) {
      setError(messageOf(err))
      return false
    }
  }

  const addAll = async (thenStart: boolean) => {
    setError(null)
    try {
      const { added, already } = await adding.mutateAsync({ id: advice.id })
      const first = added[0] ?? already[0]
      if (thenStart && first !== undefined) {
        await begin.mutateAsync({ id: first.id, minutes: FIRST_BLOCK })
      }
      props.onDone()
    } catch (err) {
      setError(messageOf(err))
    }
  }

  const more = () => {
    const title = line.replace(/\s+/g, ' ').trim()
    if (title === '') return
    void change({ add: [{ title }] }).then((ok) => {
      if (ok) setLine('')
    })
  }

  return (
    <div style={{ display: 'grid', gap: 8, minWidth: 0 }} data-suggestion={advice.id}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, minWidth: 0 }}>
        {advice.photoId !== null && (
          <PhotoThumb id={advice.photoId} size={64} alt="The photo these came from" />
        )}
        <div style={{ display: 'grid', gap: 6, minWidth: 0, flex: 1 }}>
          {rooms.length > 0 ? (
            <span style={row}>
              <span style={muted}>Room</span>
              <RoomPick
                rooms={rooms}
                value={advice.roomId ?? ''}
                label="Room for this photo"
                disabled={busy}
                onChange={(r) => {
                  void change({ room: r === '' ? null : r })
                }}
              />
            </span>
          ) : (
            advice.roomName !== null && <span style={muted}>{advice.roomName}</span>
          )}
          <p style={{ margin: 0, fontSize: 13, overflowWrap: 'anywhere' }}>{advice.summary}</p>
        </div>
      </div>
      {advice.tips.length > 0 && (
        <ul style={{ ...text, margin: 0, paddingLeft: 18, display: 'grid', gap: 2 }}>
          {advice.tips.slice(0, 3).map((tip, i) => (
            <li key={i} style={{ overflowWrap: 'anywhere' }}>
              {tip}
            </li>
          ))}
        </ul>
      )}
      {n > 0 ? (
        <ul style={{ ...list, gap: 2 }} aria-label="Tasks from the photo">
          {advice.tasks.map((t) => (
            <TaskLine
              key={t.n}
              t={t}
              color={t.areaId === null ? null : areaColor(areas, t.areaId)}
              busy={busy}
              onMinutes={(minutes) => {
                void change({ change: [{ n: t.n, minutes }] })
              }}
              onDrop={() => {
                void change({ drop: [t.n] })
              }}
            />
          ))}
        </ul>
      ) : (
        <p style={muted}>No tasks left on this one.</p>
      )}
      {n < MAX_SUGGESTED_TASKS && (
        <form
          style={row}
          onSubmit={(e) => {
            e.preventDefault()
            more()
          }}
        >
          <input
            type="text"
            aria-label="Another task for this photo"
            placeholder="Another task…"
            maxLength={MAX_TITLE_CHARS}
            value={line}
            disabled={busy}
            onChange={(e) => {
              setLine(e.currentTarget.value)
            }}
            style={{ ...field, flex: '1 1 140px' }}
          />
          <Button type="submit" disabled={busy || line.trim() === ''}>
            Add to these
          </Button>
        </form>
      )}
      <div style={row}>
        <Button
          variant="primary"
          disabled={busy || n === 0}
          onClick={() => {
            void addAll(false)
          }}
        >
          {n === 0 ? 'Add tasks' : `Add ${count(n, 'task')}`}
        </Button>
        <Button
          disabled={busy || n === 0}
          onClick={() => {
            void addAll(true)
          }}
        >
          Start the first one
        </Button>
        <Button
          style={quiet}
          disabled={busy}
          onClick={() => {
            void change({ discard: true })
          }}
        >
          Put these away
        </Button>
        <Button style={quiet} disabled={busy} onClick={props.onAnother}>
          Another photo
        </Button>
      </div>
      <p style={muted}>{KEPT_LINE}</p>
      {error !== null && (
        <p role="alert" style={failure}>
          {error}
        </p>
      )}
    </div>
  )
}

/** One task of the photo's list: its own number, its title, its length and Drop. */
function TaskLine(props: {
  t: SuggestedTask
  color: string | null
  busy: boolean
  onMinutes: (minutes: number | null) => void
  onDrop: () => void
}): ReactElement {
  const { t } = props
  const lengths: number[] = [...BLOCK_PRESETS]
  if (t.minutes !== null && !lengths.includes(t.minutes)) {
    lengths.push(t.minutes)
    lengths.sort((x, y) => x - y)
  }
  return (
    <li
      data-n={t.n}
      style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 28, minWidth: 0 }}
    >
      <span style={{ ...muted, width: 18, flex: 'none', textAlign: 'right' }}>
        <Num>{t.n}</Num>
      </span>
      {props.color !== null && <Square color={props.color} />}
      <span style={{ flex: 1, minWidth: 0, fontSize: 13, overflowWrap: 'anywhere' }}>
        {t.title}
      </span>
      <select
        aria-label={`Length of task ${String(t.n)}`}
        value={t.minutes === null ? '' : String(t.minutes)}
        disabled={props.busy}
        onChange={(e) => {
          const v = e.currentTarget.value
          props.onMinutes(v === '' ? null : Number(v))
        }}
        style={{ ...select, flex: 'none', padding: '2px 4px', fontSize: 12 }}
      >
        <option value="">–</option>
        {lengths.map((m) => (
          <option key={m} value={String(m)}>
            {m} min
          </option>
        ))}
      </select>
      <Button
        style={quiet}
        aria-label={`Drop task ${String(t.n)}`}
        disabled={props.busy}
        onClick={props.onDrop}
      >
        Drop
      </Button>
    </li>
  )
}
