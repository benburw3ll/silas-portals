// Photo to list: take, choose or paste a photo (a messy room, a pile of mail), ask an optional
// question, and todo.fromPhoto answers a line on what it shows, a few tips and three to six tasks.
// The first three come ticked; "Add n tasks" adds the ticked ones and "Start the first one" adds
// them and starts a 10-minute block on the first. The photo is downsized here before it goes.
import { useAction } from '@silas/sdk/react'
import { Button, Num } from '@silas/ui'
import { useEffect, useRef, useState, type ReactElement } from 'react'
import { addMany, board, fromPhoto, start, type Area, type PhotoAdvice } from '../contract.ts'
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
  plain,
  quiet,
  row,
  Square,
  text,
  useFocusRing,
} from './panel-shared.tsx'
import { firstImage, preparePhoto } from './panel-photo.ts'

/** The tasks the widget ticks for the owner: the easiest wins come first. */
const TICKED = 3
/** A first block on a photo's task is a short one. */
const FIRST_BLOCK = 10

/** A chosen photo with its preview URL; none where the DOM can't make one (a test's). */
const withPreview = (file: File) => ({
  file,
  url: typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : null,
})

export function PhotoPanel({ areas, onDone }: { areas: Area[]; onDone: () => void }): ReactElement {
  const [shown, setShown] = useState<ReturnType<typeof withPreview> | null>(null)
  const photo = shown?.file ?? null
  const preview = shown?.url ?? null
  const [question, setQuestion] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [preparing, setPreparing] = useState(false)
  const [advice, setAdvice] = useState<PhotoAdvice | null>(null)
  const [ticked, setTicked] = useState<boolean[]>([])
  const input = useRef<HTMLInputElement>(null)
  const look = useAction(fromPhoto)
  const addAll = useAction(addMany, { invalidates: [board] })
  const begin = useAction(start, { invalidates: [board] })

  // Let the preview's blob URL go when the photo changes or the panel closes.
  useEffect(() => {
    const url = shown?.url ?? null
    return () => {
      if (url !== null) URL.revokeObjectURL(url)
    }
  }, [shown])

  const choose = (file: File | null) => {
    if (file === null) {
      setError('That is not a photo. Choose or paste an image.')
      return
    }
    setError(null)
    setAdvice(null)
    setShown(withPreview(file))
  }

  // Ctrl+V anywhere in the window takes a copied image; a paste of text into a field stays text.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const image = firstImage(e.clipboardData?.files ?? null)
      if (image === null) return
      e.preventDefault()
      setError(null)
      setAdvice(null)
      setShown(withPreview(image))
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
      const answer = await look.mutateAsync({
        image: ready.image,
        mediaType: ready.mediaType,
        question: question.trim(),
      })
      setAdvice(answer)
      setTicked(answer.tasks.map((_, i) => i < TICKED))
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setPreparing(false)
    }
  }

  const picked = advice === null ? [] : advice.tasks.filter((_, i) => ticked[i] === true)
  const addPicked = async (thenStart: boolean) => {
    if (advice === null || picked.length === 0) return
    setError(null)
    try {
      const { added } = await addAll.mutateAsync({
        tasks: picked.map((t) => ({
          title: t.title,
          ...(t.areaId === null || !areas.some((a) => a.id === t.areaId) ? {} : { area: t.areaId }),
          ...(t.minutes === null ? {} : { minutes: t.minutes }),
        })),
        suggestion: advice.id,
      })
      const first = added[0]
      if (thenStart && first !== undefined) {
        await begin.mutateAsync({ id: first.id, minutes: FIRST_BLOCK })
      }
      onDone()
    } catch (err) {
      setError(messageOf(err))
    }
  }

  const looking = preparing || look.isPending
  const adding = addAll.isPending || begin.isPending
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
      {advice === null ? (
        <>
          {photo === null ? (
            <>
              <Button
                onClick={() => {
                  input.current?.click()
                }}
              >
                Take or choose a photo
              </Button>
              <p style={{ ...muted, marginTop: 6 }}>Or paste one (Ctrl+V).</p>
            </>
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
                <input
                  type="text"
                  aria-label="Your question about the photo (optional)"
                  placeholder="What should I do here?"
                  maxLength={300}
                  value={question}
                  onChange={(e) => {
                    setQuestion(e.currentTarget.value)
                  }}
                  style={field}
                />
                <div style={row} aria-live="polite">
                  <Button type="submit" variant="primary" disabled={looking}>
                    {looking ? 'Looking…' : 'Get tips and tasks'}
                  </Button>
                </div>
              </form>
            </div>
          )}
          <p style={{ ...muted, marginTop: 6 }}>Uses Claude, about 1¢ a photo.</p>
        </>
      ) : (
        <Advice
          advice={advice}
          areas={areas}
          ticked={ticked}
          onToggle={(i) => {
            setTicked((t) => t.map((on, j) => (j === i ? !on : on)))
          }}
          busy={adding}
          onAdd={() => {
            void addPicked(false)
          }}
          onStart={() => {
            void addPicked(true)
          }}
          onAgain={() => {
            setAdvice(null)
            setShown(null)
            setQuestion('')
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

function Advice(props: {
  advice: PhotoAdvice
  areas: Area[]
  ticked: boolean[]
  onToggle: (i: number) => void
  busy: boolean
  onAdd: () => void
  onStart: () => void
  onAgain: () => void
}): ReactElement {
  const { advice, areas, ticked } = props
  const n = ticked.filter(Boolean).length
  return (
    <div style={{ display: 'grid', gap: 8, minWidth: 0 }}>
      <p style={{ margin: 0, fontSize: 13, overflowWrap: 'anywhere' }}>{advice.summary}</p>
      {advice.tips.length > 0 && (
        <ul style={{ ...text, margin: 0, paddingLeft: 18, display: 'grid', gap: 2 }}>
          {advice.tips.slice(0, 3).map((tip, i) => (
            <li key={i} style={{ overflowWrap: 'anywhere' }}>
              {tip}
            </li>
          ))}
        </ul>
      )}
      {advice.tasks.length > 0 ? (
        <ul style={{ ...list, gap: 0 }} aria-label="Tasks from the photo">
          {advice.tasks.map((t, i) => (
            <li key={i} style={{ minWidth: 0 }}>
              <TaskTick
                title={t.title}
                minutes={t.minutes}
                color={t.areaId === null ? null : areaColor(areas, t.areaId)}
                on={ticked[i] === true}
                onToggle={() => {
                  props.onToggle(i)
                }}
              />
            </li>
          ))}
        </ul>
      ) : (
        <p style={muted}>No tasks this time.</p>
      )}
      <div style={row}>
        {advice.tasks.length > 0 && (
          <>
            <Button variant="primary" disabled={props.busy || n === 0} onClick={props.onAdd}>
              {n === 0 ? 'Add tasks' : `Add ${count(n, 'task')}`}
            </Button>
            <Button disabled={props.busy || n === 0} onClick={props.onStart}>
              Start the first one
            </Button>
          </>
        )}
        <Button style={quiet} disabled={props.busy} onClick={props.onAgain}>
          Another photo
        </Button>
      </div>
    </div>
  )
}

/** A task to pick: a checkbox the whole row wide, at least 28 px tall. */
function TaskTick(props: {
  title: string
  minutes: number | null
  color: string | null
  on: boolean
  onToggle: () => void
}): ReactElement {
  const ring = useFocusRing()
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={props.on}
      onClick={props.onToggle}
      {...ring.focus}
      style={{
        ...plain,
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        width: '100%',
        minHeight: 28,
        padding: '2px 4px',
        borderRadius: 6,
        ...ring.ring,
      }}
    >
      <span
        aria-hidden
        style={{
          display: 'grid',
          placeItems: 'center',
          width: 16,
          height: 16,
          flex: 'none',
          boxSizing: 'border-box',
          borderRadius: 4,
          border: '1px solid var(--wb-control-border)',
          background: props.on ? 'var(--wb-control-bg)' : 'transparent',
          fontSize: 11,
          lineHeight: 1,
        }}
      >
        {props.on ? '✓' : ''}
      </span>
      {props.color !== null && <Square color={props.color} />}
      <span style={{ ...cut, flex: 1, fontSize: 13 }}>{props.title}</span>
      {props.minutes !== null && (
        <span style={{ ...muted, flex: 'none' }}>
          <Num>{props.minutes}</Num> min
        </span>
      )}
    </button>
  )
}
