// Photo to list (ADR-0057, amended): one step of the List view, opened by the button beside the
// add line and tied to no room. Take, choose or paste a photo (a messy room, a pile of mail), ask
// an optional question, and todo.fromPhoto keeps the photo, in no room, and makes a list of it:
// the same path as a photo sent to the bot. The list it makes waits loose at the top of the List
// view (ui/loose.tsx), where its rows are moved onto the to-do list or left. The photo is
// downsized here before it goes; a kept photo is placed in a room from the Rooms view.
import { useAction, useQuery } from '@silas/sdk/react'
import { Button } from '@silas/ui'
import { useEffect, useId, useRef, useState, type ReactElement } from 'react'
import { board, fromPhoto, roomPhotos, suggestion, updated } from '../contract.ts'
import { cut, failure, field, heading, messageOf, muted, quiet, row } from './panel-shared.tsx'
import { firstImage, preparePhoto } from './panel-photo.ts'

/** The one line on what happens to the photo and the list. */
export const KEPT_LINE =
  'The photo is kept until you delete it. Nothing goes on your list until you move it there.'

/** A chosen photo with its preview URL; none where the DOM can't make one (a test's). */
const withPreview = (file: File) => ({
  file,
  url: typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : null,
})

export function PhotoStep(props: {
  /** The list came back: the step closes, and the list shows loose. */
  onDone: () => void
}): ReactElement {
  const titleId = useId()
  const [shown, setShown] = useState<ReturnType<typeof withPreview> | null>(null)
  const photo = shown?.file ?? null
  const preview = shown?.url ?? null
  const [question, setQuestion] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [preparing, setPreparing] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  // A list already open is put in the new one's place: the step says so before the photo goes.
  const open = useQuery(suggestion, {}, { refreshOn: [updated] })
  const listOpen = (open.data?.suggestion ?? null) !== null
  const look = useAction(fromPhoto, { invalidates: [suggestion, board, roomPhotos] })

  // Let the preview's blob URL go when the photo changes or the step closes.
  useEffect(() => {
    const url = shown?.url ?? null
    return () => {
      if (url !== null) URL.revokeObjectURL(url)
    }
  }, [shown])

  const take = (file: File) => {
    setError(null)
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
      // No room: the step is tied to none. A room is the place of a task, chosen when it moves.
      await look.mutateAsync({
        image: ready.image,
        mediaType: ready.mediaType,
        question: question.trim(),
      })
      props.onDone()
    } catch (err) {
      // Claude couldn't be asked, but the photo was kept: the Rooms view reads it on todo.updated.
      setError(messageOf(err))
    } finally {
      setPreparing(false)
    }
  }

  const looking = preparing || look.isPending
  return (
    <section aria-labelledby={titleId} data-photo-step="" style={{ minWidth: 0 }}>
      <h3 id={titleId} style={heading}>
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
      <p style={{ ...muted, marginTop: 6 }}>
        Uses Claude, about 1¢ a photo. {KEPT_LINE}
        {listOpen && " Its list takes the place of the one that's open."}
      </p>
      {error !== null && (
        <p role="alert" style={{ ...failure, marginTop: 6 }}>
          {error}
        </p>
      )}
    </section>
  )
}
