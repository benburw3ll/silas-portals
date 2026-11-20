// Photos's widget (ADR-0041): every kept photo in a grid, newest first. A click enlarges one with
// its time and size, and Copy (to the clipboard), Save (a download) and Delete. Select turns the
// grid into checkboxes for deleting several at once, with one confirm. "Show more" pages on.
import { useAction, useConnection, useOwner, useQuery } from '@silas/sdk/react'
import {
  Button,
  COMPACT_STATE_TEXT,
  COMPACT_STATE_TONE,
  dayLabel,
  StaleBadge,
  useWidgetPage,
  WidgetFrame,
  type CompactLine,
} from '@silas/ui'
import { useState, type CSSProperties } from 'react'
import { image, list, MAX_LIST, remove, updated, type Item } from '../contract.ts'
import { manifest } from '../manifest.ts'

const WIDTH = 360
/** Small text in the family's muted colour, as the other bodies write it (#895). */
const muted: CSSProperties = { fontSize: 11, color: 'var(--wb-text-muted)' }
const PAGE = 24

const timeOf = (at: string, timeZone: string | undefined) =>
  new Date(at).toLocaleString('en-US', {
    ...(timeZone === undefined ? {} : { timeZone }),
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })

const sizeOf = (bytes: number) =>
  bytes >= 1_000_000
    ? `${(bytes / 1_000_000).toFixed(1)} MB`
    : `${String(Math.max(1, Math.round(bytes / 1000)))} KB`

const dataUrl = (img: { type: string; data: string }) => `data:${img.type};base64,${img.data}`

/** The compact line: how many photos are kept, and when the newest came. */
function compactLine(
  total: number | undefined,
  newest: Item | undefined,
  failed: boolean,
  offline: boolean,
  timeZone: string | undefined,
): CompactLine {
  if (offline) {
    return { value: '--', state: COMPACT_STATE_TEXT.offline, tone: COMPACT_STATE_TONE.offline }
  }
  if (total === undefined) {
    return failed
      ? { value: '--', state: COMPACT_STATE_TEXT.failing, tone: COMPACT_STATE_TONE.failing }
      : { value: '--' }
  }
  if (total === 0 || newest === undefined) {
    return { value: '--', state: COMPACT_STATE_TEXT.empty, tone: COMPACT_STATE_TONE.empty }
  }
  return { value: String(total), state: `Newest ${timeOf(newest.at, timeZone)}`, tone: 'info' }
}

/** A JPEG or other image as a PNG blob: the clipboard takes PNG only. */
async function asPng(img: { type: string; data: string }): Promise<Blob> {
  const bytes = Uint8Array.from(atob(img.data), (c) => c.charCodeAt(0))
  const bitmap = await createImageBitmap(new Blob([bytes], { type: img.type }))
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
  const g = canvas.getContext('2d')
  if (g === null) throw new Error('no 2d canvas')
  g.drawImage(bitmap, 0, 0)
  return await canvas.convertToBlob({ type: 'image/png' })
}

function Tile(props: {
  item: Item
  selecting: boolean
  selected: boolean
  onOpen: () => void
  onToggle: () => void
}) {
  const img = useQuery(image, { id: props.item.id })
  const style: CSSProperties = {
    width: '100%',
    aspectRatio: '1',
    objectFit: 'cover',
    borderRadius: 6,
    display: 'block',
    cursor: 'pointer',
    background: 'var(--wb-control-bg)',
    // The family's tokens only: a selected tile is ringed in the text colour, never green (#843).
    outline: props.selected ? '2px solid var(--wb-text)' : undefined,
    opacity: props.selecting && !props.selected ? 0.6 : 1,
  }
  const label = `Photo from ${dayLabel(props.item.day)}`
  const click = props.selecting ? props.onToggle : props.onOpen
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={props.selecting ? props.selected : undefined}
      onClick={click}
      style={{ padding: 0, border: 0, background: 'none', position: 'relative' }}
    >
      {img.data === undefined ? (
        <div style={style} />
      ) : (
        <img src={dataUrl(img.data)} alt={label} style={style} />
      )}
      {props.selecting && (
        <span
          aria-hidden
          style={{
            position: 'absolute',
            top: 4,
            right: 4,
            width: 16,
            height: 16,
            borderRadius: 8,
            border: '2px solid var(--wb-text)',
            background: props.selected ? 'var(--wb-text)' : 'var(--wb-card-bg)',
          }}
        />
      )}
    </button>
  )
}

function Enlarged(props: {
  item: Item
  timeZone: string | undefined
  onClose: () => void
  onDelete: (id: string) => void
}) {
  const img = useQuery(image, { id: props.item.id })
  const [note, setNote] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  const it = props.item
  const copy = async () => {
    if (img.data === undefined) return
    try {
      // The PNG as a promise, so the write starts inside the click: a browser lets a page write
      // to the clipboard only while the press is fresh, and a large photo takes a moment.
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': asPng(img.data) })])
      setNote('Copied. Paste it anywhere.')
    } catch {
      setNote("Couldn't copy it here: use Save instead.")
    }
  }
  const save = () => {
    if (img.data === undefined) return
    const a = document.createElement('a')
    a.href = dataUrl(img.data)
    a.download = it.fileName
    a.click()
    setNote(`Saved as ${it.fileName} in your downloads.`)
  }
  return (
    <div style={{ display: 'grid', gap: 8 }}>
      {img.data === undefined ? (
        <div style={{ height: 240, borderRadius: 8, background: 'var(--wb-control-bg)' }} />
      ) : (
        <img
          src={dataUrl(img.data)}
          alt={`Photo from ${dayLabel(it.day)}`}
          style={{ maxWidth: '100%', maxHeight: 480, borderRadius: 8, justifySelf: 'center' }}
        />
      )}
      <div style={muted}>
        {timeOf(it.at, props.timeZone)} · {String(it.width)}×{String(it.height)} ·{' '}
        {sizeOf(it.bytes)}
        {it.caption === '' ? null : <div>“{it.caption}”</div>}
      </div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <Button variant="primary" onClick={() => void copy()} disabled={img.data === undefined}>
          Copy
        </Button>
        <Button onClick={save} disabled={img.data === undefined}>
          Save
        </Button>
        {confirming ? (
          <>
            <Button
              onClick={() => {
                props.onDelete(it.id)
              }}
            >
              Yes, delete it
            </Button>
            <Button
              onClick={() => {
                setConfirming(false)
              }}
            >
              Keep it
            </Button>
          </>
        ) : (
          <Button
            onClick={() => {
              setConfirming(true)
            }}
          >
            Delete
          </Button>
        )}
        <Button onClick={props.onClose}>Back</Button>
      </div>
      {note === null ? null : <p style={{ margin: 0, fontSize: 12 }}>{note}</p>}
    </div>
  )
}

export default function Widget() {
  const { page } = useWidgetPage()
  const [limit, setLimit] = useState(PAGE)
  const query = useQuery(list, { limit, offset: 0 }, { refreshOn: [updated] })
  const del = useAction(remove, { invalidates: [list] })
  const offline = useConnection() === 'offline'
  const timeZone = useOwner()?.timeZone
  const [open, setOpen] = useState<string | null>(null)
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [confirming, setConfirming] = useState(false)

  const data = query.data
  const shown = data?.items ?? []
  const newest = shown[0]
  const openItem = shown.find((i) => i.id === open)
  const toggle = (id: string) => {
    const next = new Set(selected)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setSelected(next)
  }
  const stopSelecting = () => {
    setSelecting(false)
    setSelected(new Set())
    setConfirming(false)
  }
  const deleteIds = (ids: string[]) => {
    del.mutate(
      { ids },
      {
        onSuccess: () => {
          setOpen(null)
          stopSelecting()
        },
      },
    )
  }

  const columns = page ? 'repeat(auto-fill, minmax(140px, 1fr))' : 'repeat(4, 1fr)'
  return (
    <WidgetFrame
      family="glass"
      title={manifest.name}
      width={WIDTH}
      page={page ? 'wide' : undefined}
      compact={compactLine(data?.total, newest, query.isError, offline, timeZone)}
      actions={
        <StaleBadge
          updatedAt={query.dataUpdatedAt > 0 ? new Date(query.dataUpdatedAt) : null}
          staleAfterMs={24 * 60 * 60_000}
          offline={offline}
        />
      }
    >
      {data === undefined ? (
        <p>{query.isError ? "Couldn't load the photos." : 'Loading…'}</p>
      ) : openItem !== undefined ? (
        <Enlarged
          item={openItem}
          timeZone={timeZone}
          onClose={() => {
            setOpen(null)
          }}
          onDelete={(id) => {
            deleteIds([id])
          }}
        />
      ) : data.total === 0 ? (
        <p>No photos yet. Send the bot a photo with no caption and it lands here.</p>
      ) : (
        <div style={{ display: 'grid', gap: 8 }}>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <span style={{ ...muted, marginRight: 'auto' }}>
              {String(data.total)} photo{data.total === 1 ? '' : 's'}
            </span>
            {!selecting ? (
              <Button
                onClick={() => {
                  setSelecting(true)
                }}
              >
                Select
              </Button>
            ) : confirming ? (
              <>
                <Button
                  onClick={() => {
                    deleteIds([...selected])
                  }}
                >
                  Yes, delete {String(selected.size)}
                </Button>
                <Button
                  onClick={() => {
                    setConfirming(false)
                  }}
                >
                  Keep them
                </Button>
              </>
            ) : (
              <>
                <Button
                  disabled={selected.size === 0}
                  onClick={() => {
                    setConfirming(true)
                  }}
                >
                  Delete {String(selected.size)}
                </Button>
                <Button onClick={stopSelecting}>Done</Button>
              </>
            )}
          </div>
          {newest !== undefined && !newest.inFolder ? (
            <p style={{ ...muted, margin: 0 }}>
              Only in the app: set a folder for copies with{' '}
              <code>cli plugins folder photos &lt;folder&gt;</code>.
            </p>
          ) : null}
          <div style={{ display: 'grid', gridTemplateColumns: columns, gap: 6 }}>
            {shown.map((item) => (
              <Tile
                key={item.id}
                item={item}
                selecting={selecting}
                selected={selected.has(item.id)}
                onOpen={() => {
                  setOpen(item.id)
                }}
                onToggle={() => {
                  toggle(item.id)
                }}
              />
            ))}
          </div>
          {shown.length < data.total ? (
            <Button
              onClick={() => {
                setLimit(Math.min(MAX_LIST, limit + PAGE))
              }}
            >
              Show more
            </Button>
          ) : null}
          {del.isError ? <p style={{ margin: 0 }}>Couldn't delete: {del.error.message}</p> : null}
        </div>
      )}
    </WidgetFrame>
  )
}
