// Files's widget (ADR-0041, ADR-0078): three tabs at the top, Photos, Videos and Files, each with
// what the bot was sent of that kind, newest first. Photos are a grid: a click enlarges one with
// its time and size, and Copy (to the clipboard), Save (a download) and Delete. Videos and files
// are rows: a click opens one, a video playing in place, a file with Save only (its contents are
// never shown here). Select turns the tab's items into checkboxes for deleting several at once,
// with one confirm. "Show more" pages on. A photo is added here too (ADR-0081): Paste image (the
// screenshot on the clipboard), Add photo, Ctrl+V or a drop stages it (ui/add.tsx), and Send to
// Telegram puts a kept photo in the chat.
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
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  file,
  image,
  list,
  MAX_LIST,
  remove,
  send,
  updated,
  type Item,
  type Kind,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import {
  AddStep,
  canReadClipboard,
  clipboardImage,
  imagesOf,
  MAX_STAGED,
  release,
  sendToTelegram,
  stagedOf,
  type Staged,
} from './add.tsx'

const WIDTH = 360
/** Small text in the family's muted colour, as the other bodies write it (#895). */
const muted: CSSProperties = { fontSize: 11, color: 'var(--wb-text-muted)' }
/** A plain line in the body's small secondary text: an empty tab's, the loading line (#1496). */
const plain: CSSProperties = { margin: 0, fontSize: 12, color: 'var(--wb-text-secondary)' }
const PAGE = 24

const TABS: readonly { kind: Kind; label: string; one: string; many: string }[] = [
  { kind: 'photo', label: 'Photos', one: 'photo', many: 'photos' },
  { kind: 'video', label: 'Videos', one: 'video', many: 'videos' },
  { kind: 'file', label: 'Files', one: 'file', many: 'files' },
]
const tabOf = (kind: Kind) =>
  TABS.find((t) => t.kind === kind) ?? { kind, label: '', one: kind, many: `${kind}s` }
const EMPTY: Record<Kind, string> = {
  photo:
    'No photos yet. Send the bot a photo with no caption and it lands here, or add one: paste a screenshot (Ctrl+V), choose a photo or drop it here.',
  video: 'No videos yet. Send the bot a video and it lands here.',
  file: 'No files yet. Send the bot a file (up to 20 MB) and it lands here.',
}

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

const lengthOf = (seconds: number) =>
  `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, '0')}`

const dataUrl = (img: { type: string; data: string }) => `data:${img.type};base64,${img.data}`

const bytesOf = (data: string) => Uint8Array.from(atob(data), (c) => c.charCodeAt(0))

/** What a video or file row is called: its own name, else its kind and day. */
const titleOf = (item: Item) =>
  item.name !== ''
    ? item.name
    : `${item.kind === 'video' ? 'Video' : 'File'} from ${dayLabel(item.day)}`

/** Hands the bytes to the browser as a download, never as a page to open. */
function download(got: { name: string; data: string }) {
  const url = URL.createObjectURL(
    new Blob([bytesOf(got.data)], { type: 'application/octet-stream' }),
  )
  const a = document.createElement('a')
  a.href = url
  a.download = got.name
  a.click()
  setTimeout(() => {
    URL.revokeObjectURL(url)
  }, 10_000)
}

/** The compact line: how many items are kept, and when the newest came. */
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
  const bitmap = await createImageBitmap(new Blob([bytesOf(img.data)], { type: img.type }))
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
  const g = canvas.getContext('2d')
  if (g === null) throw new Error('no 2d canvas')
  g.drawImage(bitmap, 0, 0)
  return await canvas.convertToBlob({ type: 'image/png' })
}

/** The tabs: pressed buttons in a group, each with its count. */
function Tabs(props: {
  value: Kind
  counts: Record<Kind, number> | undefined
  onChange: (k: Kind) => void
}) {
  return (
    <div
      role="group"
      aria-label="Kind"
      style={{
        display: 'flex',
        gap: 2,
        padding: 2,
        borderRadius: 8,
        background: 'var(--wb-control-bg)',
        justifySelf: 'start',
      }}
    >
      {TABS.map((t) => {
        const on = t.kind === props.value
        const n = props.counts?.[t.kind]
        return (
          <button
            key={t.kind}
            type="button"
            aria-pressed={on}
            onClick={() => {
              props.onChange(t.kind)
            }}
            style={{
              padding: '4px 12px',
              border: 0,
              borderRadius: 6,
              font: 'inherit',
              fontSize: 12,
              cursor: 'pointer',
              background: on ? 'var(--wb-card-bg)' : 'transparent',
              color: on ? 'var(--wb-text)' : 'var(--wb-text-muted)',
              fontWeight: on ? 600 : 500,
            }}
          >
            {t.label}
            {n === undefined || n === 0 ? null : (
              <span style={{ marginLeft: 6, opacity: 0.7 }}>{String(n)}</span>
            )}
          </button>
        )
      })}
    </div>
  )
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
      {props.selecting && <Check on={props.selected} corner />}
    </button>
  )
}

function Check(props: { on: boolean; corner?: boolean }) {
  return (
    <span
      aria-hidden
      style={{
        ...(props.corner === true ? { position: 'absolute', top: 4, right: 4 } : {}),
        flex: 'none',
        width: 16,
        height: 16,
        boxSizing: 'border-box',
        borderRadius: 8,
        border: '2px solid var(--wb-text)',
        background: props.on ? 'var(--wb-text)' : 'var(--wb-card-bg)',
      }}
    />
  )
}

/** A video's or file's row: its name, then its length (a video), size and when it came. */
function Row(props: {
  item: Item
  timeZone: string | undefined
  selecting: boolean
  selected: boolean
  onOpen: () => void
  onToggle: () => void
}) {
  const it = props.item
  const facts = [
    ...(it.kind === 'video' && it.seconds > 0 ? [lengthOf(it.seconds)] : []),
    sizeOf(it.bytes),
    timeOf(it.at, props.timeZone),
  ]
  return (
    <li style={{ borderBottom: '1px solid var(--wb-card-border)' }}>
      <button
        type="button"
        aria-label={titleOf(it)}
        aria-pressed={props.selecting ? props.selected : undefined}
        onClick={props.selecting ? props.onToggle : props.onOpen}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          width: '100%',
          padding: '8px 2px',
          border: 0,
          background: 'none',
          color: 'inherit',
          font: 'inherit',
          textAlign: 'left',
          cursor: 'pointer',
        }}
      >
        {props.selecting && <Check on={props.selected} />}
        <span aria-hidden style={{ ...muted, fontSize: 14, width: 18, textAlign: 'center' }}>
          {it.kind === 'video' ? '▶' : '▤'}
        </span>
        <span style={{ display: 'grid', gap: 2, minWidth: 0 }}>
          <span
            style={{
              fontSize: 13,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {titleOf(it)}
          </span>
          <span style={muted}>{facts.join(' · ')}</span>
        </span>
      </button>
    </li>
  )
}

/** Delete with one confirm, as every view here does it. */
function DeleteButton(props: { onDelete: () => void }) {
  const [confirming, setConfirming] = useState(false)
  return confirming ? (
    <>
      <Button onClick={props.onDelete}>Yes, delete it</Button>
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
  )
}

function Facts(props: { item: Item; timeZone: string | undefined; size?: boolean }) {
  const it = props.item
  return (
    <div style={muted}>
      {timeOf(it.at, props.timeZone)}
      {props.size === true && it.width > 0 ? ` · ${String(it.width)}×${String(it.height)}` : ''}
      {it.kind === 'video' && it.seconds > 0 ? ` · ${lengthOf(it.seconds)}` : ''} ·{' '}
      {sizeOf(it.bytes)}
      {it.caption === '' ? null : <div>“{it.caption}”</div>}
    </div>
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
  const toChat = useAction(send)
  const [sending, setSending] = useState(false)
  const it = props.item
  const toTelegram = async () => {
    if (img.data === undefined) return
    setSending(true)
    setNote('Sending…')
    const blob = new Blob([bytesOf(img.data.data)], { type: img.data.type })
    const went = await sendToTelegram(blob, it.id, toChat.mutateAsync)
    setNote(went.line)
    setSending(false)
  }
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
      <Facts item={it} timeZone={props.timeZone} size />
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <Button variant="primary" onClick={() => void copy()} disabled={img.data === undefined}>
          Copy
        </Button>
        <Button onClick={save} disabled={img.data === undefined}>
          Save
        </Button>
        <Button onClick={() => void toTelegram()} disabled={img.data === undefined || sending}>
          Send to Telegram
        </Button>
        <DeleteButton
          onDelete={() => {
            props.onDelete(it.id)
          }}
        />
        <Button onClick={props.onClose}>Back</Button>
      </div>
      {note === null ? null : (
        <p role="status" style={{ margin: 0, fontSize: 12 }}>
          {note}
        </p>
      )}
    </div>
  )
}

/**
 * A video or file opened: a video (an MP4) plays in place; a file only says what it is, with
 * Save. Its bytes are fetched only here, once opened.
 */
function Opened(props: {
  item: Item
  timeZone: string | undefined
  onClose: () => void
  onDelete: (id: string) => void
}) {
  const it = props.item
  const got = useQuery(file, { id: it.id })
  const [note, setNote] = useState<string | null>(null)
  const playable = it.kind === 'video' && it.mediaType === 'video/mp4'
  const data = got.data
  // The video's bytes as a URL the player reads, made once per fetch and let go when it changes.
  const url = useMemo(
    () =>
      !playable || data === undefined
        ? null
        : URL.createObjectURL(new Blob([bytesOf(data.data)], { type: 'video/mp4' })),
    [playable, data],
  )
  useEffect(
    () => () => {
      if (url !== null) URL.revokeObjectURL(url)
    },
    [url],
  )
  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <strong style={{ fontSize: 14, overflowWrap: 'anywhere' }}>{titleOf(it)}</strong>
      {playable &&
        (url === null ? (
          <div style={{ height: 240, borderRadius: 8, background: 'var(--wb-control-bg)' }} />
        ) : (
          <video
            src={url}
            controls
            playsInline
            aria-label={titleOf(it)}
            style={{ maxWidth: '100%', maxHeight: 480, borderRadius: 8, justifySelf: 'center' }}
          />
        ))}
      <Facts item={it} timeZone={props.timeZone} />
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <Button
          variant="primary"
          disabled={data === undefined}
          onClick={() => {
            if (data === undefined) return
            download(data)
            setNote(`Saved as ${data.name} in your downloads.`)
          }}
        >
          Save
        </Button>
        <DeleteButton
          onDelete={() => {
            props.onDelete(it.id)
          }}
        />
        <Button onClick={props.onClose}>Back</Button>
      </div>
      {got.isError ? <p style={{ margin: 0, fontSize: 12 }}>Couldn't load it.</p> : null}
      {note === null ? null : <p style={{ margin: 0, fontSize: 12 }}>{note}</p>}
    </div>
  )
}

export default function Widget() {
  const { page } = useWidgetPage()
  const [tab, setTab] = useState<Kind>('photo')
  const [limit, setLimit] = useState(PAGE)
  const query = useQuery(list, { kind: tab, limit, offset: 0 }, { refreshOn: [updated] })
  const del = useAction(remove, { invalidates: [list] })
  const offline = useConnection() === 'offline'
  const timeZone = useOwner()?.timeZone
  const [open, setOpen] = useState<string | null>(null)
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [confirming, setConfirming] = useState(false)
  // Photos chosen, pasted or dropped, waiting for the owner's press (ADR-0081).
  const [staged, setStaged] = useState<readonly Staged[] | null>(null)
  const [leftOut, setLeftOut] = useState(0)
  /** The staged photos as the handlers last set them, for letting their previews go. */
  const live = useRef<readonly Staged[]>([])
  const [note, setNote] = useState<string | null>(null)
  const chooser = useRef<HTMLInputElement>(null)

  const data = query.data
  const shown = data?.items ?? []
  const newest = shown[0]
  const openItem = shown.find((i) => i.id === open)
  const all =
    data === undefined ? undefined : data.counts.photo + data.counts.video + data.counts.file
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
  const pick = (kind: Kind) => {
    setTab(kind)
    setLimit(PAGE)
    setOpen(null)
    setNote(null)
    stopSelecting()
  }
  /**
   * Stages the images among `files`, the first MAX_STAGED of them; false when there is none.
   * While photos already wait, nothing new is staged: a run in hand keeps its own photos.
   */
  const stage = (files: FileList | readonly File[] | null | undefined): boolean => {
    if (staged !== null) return true
    const images = imagesOf(files)
    if (images.length === 0) return false
    pick('photo')
    const next = stagedOf(images.slice(0, MAX_STAGED))
    live.current = next
    setLeftOut(Math.max(0, images.length - MAX_STAGED))
    setStaged(next)
    return true
  }
  const unstage = () => {
    release(live.current)
    live.current = []
    setStaged(null)
  }
  // Previews still waiting when the widget goes are let go with it.
  useEffect(() => {
    const waiting = live
    return () => {
      release(waiting.current)
    }
  }, [])
  // Ctrl+V anywhere in this portal's window takes a copied image, with no click on it first. Set
  // again on each render, so it stages against what is on screen now.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (stage(e.clipboardData?.files)) e.preventDefault()
    }
    document.addEventListener('paste', onPaste)
    return () => {
      document.removeEventListener('paste', onPaste)
    }
  })
  const pasteImage = async () => {
    const got = await clipboardImage()
    if (got.ok) stage([got.file])
    else setNote(got.line)
  }
  const addButtons = (
    <>
      {canReadClipboard() ? (
        <Button
          title="Adds the screenshot or picture you copied (Ctrl+V does too)"
          onClick={() => void pasteImage()}
        >
          Paste image
        </Button>
      ) : null}
      <Button
        title="Or paste one (Ctrl+V), or drop it here"
        onClick={() => {
          chooser.current?.click()
        }}
      >
        Add photo
      </Button>
    </>
  )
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
  const named = tabOf(tab)

  const columns = page ? 'repeat(auto-fill, minmax(140px, 1fr))' : 'repeat(4, 1fr)'
  return (
    <WidgetFrame
      family="glass"
      title={manifest.name}
      width={WIDTH}
      page={page ? 'wide' : undefined}
      compact={compactLine(all, newest, query.isError, offline, timeZone)}
      actions={
        <StaleBadge
          updatedAt={query.dataUpdatedAt > 0 ? new Date(query.dataUpdatedAt) : null}
          staleAfterMs={24 * 60 * 60_000}
          offline={offline}
        />
      }
    >
      {/* Image files dropped on it are staged, as a paste anywhere in the window is (above). */}
      <div
        style={{ display: 'grid', gap: 8 }}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) e.preventDefault()
        }}
        onDrop={(e) => {
          if (e.dataTransfer.files.length === 0) return
          e.preventDefault()
          if (!stage(e.dataTransfer.files)) setNote('That is not a photo.')
        }}
      >
        <input
          ref={chooser}
          type="file"
          accept="image/*"
          multiple
          aria-label="Photos to add"
          tabIndex={-1}
          style={{ display: 'none' }}
          onChange={(e) => {
            if (!stage(e.currentTarget.files)) setNote('That is not a photo.')
            // The same file chosen again is still a change.
            e.currentTarget.value = ''
          }}
        />
        {openItem === undefined && staged === null && (
          <Tabs value={tab} counts={data?.counts} onChange={pick} />
        )}
        {staged !== null ? (
          <AddStep
            staged={staged}
            leftOut={leftOut}
            onDone={(line) => {
              unstage()
              setNote(line)
            }}
            onCancel={unstage}
          />
        ) : data === undefined ? (
          query.isError ? (
            // A failed read in Money's style (plugins/money/ui): one red line.
            <p role="alert" style={{ margin: 0, fontSize: 13, color: 'var(--wb-tone-bad)' }}>
              Couldn't load them.
            </p>
          ) : (
            <p style={plain}>Loading…</p>
          )
        ) : openItem !== undefined ? (
          openItem.kind === 'photo' ? (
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
          ) : (
            <Opened
              item={openItem}
              timeZone={timeZone}
              onClose={() => {
                setOpen(null)
              }}
              onDelete={(id) => {
                deleteIds([id])
              }}
            />
          )
        ) : data.total === 0 ? (
          <>
            <p style={plain}>{EMPTY[tab]}</p>
            {tab === 'photo' ? <div style={{ display: 'flex', gap: 6 }}>{addButtons}</div> : null}
          </>
        ) : (
          <>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
              <span style={{ ...muted, marginRight: 'auto' }}>
                {String(data.total)} {data.total === 1 ? named.one : named.many}
              </span>
              {!selecting ? (
                <>
                  {tab === 'photo' ? addButtons : null}
                  <Button
                    onClick={() => {
                      setSelecting(true)
                    }}
                  >
                    Select
                  </Button>
                </>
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
            {tab === 'photo' ? (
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
            ) : (
              <ul style={{ margin: 0, padding: 0, listStyle: 'none' }}>
                {shown.map((item) => (
                  <Row
                    key={item.id}
                    item={item}
                    timeZone={timeZone}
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
              </ul>
            )}
            {shown.length >= data.total ? null : limit < MAX_LIST ? (
              <Button
                onClick={() => {
                  setLimit(Math.min(MAX_LIST, limit + PAGE))
                }}
              >
                Show more
              </Button>
            ) : (
              // A list reads at most MAX_LIST, so a press past it would show nothing new.
              <p style={{ ...muted, margin: 0 }}>
                The newest {String(MAX_LIST)} {named.many} are shown.
              </p>
            )}
          </>
        )}
        {note === null || staged !== null || openItem !== undefined ? null : (
          <p role="status" style={{ margin: 0, fontSize: 12 }}>
            {note}
          </p>
        )}
        {del.isError ? (
          <p role="alert" style={{ margin: 0, fontSize: 13, color: 'var(--wb-tone-bad)' }}>
            Couldn't delete: {del.error.message}
          </p>
        ) : null}
      </div>
    </WidgetFrame>
  )
}
