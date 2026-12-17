// Adding a photo in the widget, and sending one to the phone (ADR-0081). A photo chosen, pasted
// or dropped waits here as a preview until the owner presses: "Send to Telegram" keeps it and
// sends it to the chat, "Just keep it" only keeps it. Nothing is kept or sent before a press.
// Telegram takes a JPEG or PNG of at most 10 MB whose sides add up to 10,000 px at most; any
// other photo goes as a JPEG copy made here with a canvas, and the original stays in Files.
import { toBase64 } from '@silas/sdk'
import { useAction } from '@silas/sdk/react'
import { Button } from '@silas/ui'
import { useState, type CSSProperties } from 'react'
import { add, list, MAX_ADD_BYTES, MAX_SEND_BYTES, send, type SendStatus } from '../contract.ts'

/** The most photos one add takes. */
export const MAX_STAGED = 10
/** The long side of a copy made for Telegram, which shows a photo no larger. */
const COPY_EDGE = 2560
const COPY_QUALITY = 0.9
/** Telegram refuses a photo whose width and height add up to more. */
const MAX_SIDES = 10_000
/** Telegram refuses a photo more than 20 times longer than it is wide. */
const MAX_RATIO = 20

const muted: CSSProperties = { fontSize: 11, color: 'var(--wb-text-muted)' }

/** The images among chosen, pasted or dropped files. */
export const imagesOf = (files: FileList | readonly File[] | null | undefined): File[] =>
  [...(files ?? [])].filter((f) => f.type.startsWith('image/'))

/** Whether this window has a clipboard to read: a page on plain HTTP and an old browser don't. */
export const canReadClipboard = (): boolean =>
  typeof (navigator.clipboard as Clipboard | undefined)?.read === 'function'

/**
 * The picture on the clipboard, as a press of Paste image reads it: a screenshot, or an image
 * copied in an app. A picture file copied in File Explorer isn't given to a page this way, only
 * to a Ctrl+V, so the line for an empty answer says so. Never throws.
 */
export async function clipboardImage(): Promise<
  { ok: true; file: File } | { ok: false; line: string }
> {
  try {
    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find((t) => t.startsWith('image/'))
      if (type === undefined) continue
      return { ok: true, file: new File([await item.getType(type)], 'The pasted image', { type }) }
    }
    return {
      ok: false,
      line: 'No image on the clipboard. Take a screenshot or copy a picture first; for a copied file, press Ctrl+V.',
    }
  } catch {
    return { ok: false, line: "Couldn't read the clipboard here: press Ctrl+V instead." }
  }
}

const messageOf = (err: unknown) => (err instanceof Error ? err.message : 'It failed.')

/**
 * What the line under the buttons says for each answer of `photos.send`. The alert is closed as
 * it goes and has no buttons, so it is never open, snoozed or muted.
 */
const SENT_LINES: Record<SendStatus, string> = {
  sent: 'Sent to Telegram.',
  'no-telegram': "Not sent: Telegram isn't set up.",
  off: "Not sent: “Photo sent to the phone” is switched off in the hub's alert settings.",
  cooldown: 'Not sent: the hourly limit on Telegram messages was reached. Try again later.',
  // Core tries once more by itself when the send surely didn't land; a press before that sends nothing.
  failed:
    "Telegram didn't take it. It is tried once more by itself; if it doesn't arrive, send it again later.",
  open: 'Not sent.',
  snoozed: 'Not sent.',
  muted: 'Not sent.',
}
export const sentLine = (status: SendStatus): string => SENT_LINES[status]

interface Size {
  width: number
  height: number
}

/** A photo as the browser decodes it; null where it can't (no decoder, as in tests). */
async function decode(blob: Blob): Promise<ImageBitmap | null> {
  if (typeof createImageBitmap !== 'function') return null
  try {
    return await createImageBitmap(blob)
  } catch {
    return null
  }
}

/** The photo's size in pixels, when the browser can tell. */
export async function sizeOf(blob: Blob): Promise<Size | null> {
  const bitmap = await decode(blob)
  if (bitmap === null) return null
  const size = { width: bitmap.width, height: bitmap.height }
  bitmap.close()
  return size
}

/**
 * What goes to Telegram for a photo: nothing extra when it can go as it is, a JPEG copy (base64)
 * when it can't, or `ok: false` when it can't and no copy could be made here.
 */
export async function telegramCopy(
  blob: Blob,
): Promise<{ ok: true; copy?: string } | { ok: false }> {
  const bitmap = await decode(blob)
  try {
    const typed = blob.type === 'image/jpeg' || blob.type === 'image/png'
    const sides = bitmap === null ? 0 : bitmap.width + bitmap.height
    const long = bitmap === null ? 1 : Math.max(bitmap.width, bitmap.height)
    const short = bitmap === null ? 1 : Math.max(1, Math.min(bitmap.width, bitmap.height))
    if (typed && blob.size <= MAX_SEND_BYTES && sides <= MAX_SIDES && long / short <= MAX_RATIO) {
      return { ok: true }
    }
    if (bitmap === null || typeof OffscreenCanvas !== 'function') return { ok: false }
    const scale = Math.min(1, COPY_EDGE / long)
    const w = Math.max(1, Math.round(bitmap.width * scale))
    const h = Math.max(1, Math.round(bitmap.height * scale))
    // A strip longer than 20 times its width (a whole page's screenshot) gets white at its sides
    // until it is one Telegram takes.
    const least = Math.ceil(Math.max(w, h) / MAX_RATIO)
    const cw = Math.max(w, least)
    const ch = Math.max(h, least)
    const canvas = new OffscreenCanvas(cw, ch)
    const g = canvas.getContext('2d')
    if (g === null) return { ok: false }
    // A JPEG has no see-through parts: they go white, not black.
    g.fillStyle = '#fff'
    g.fillRect(0, 0, cw, ch)
    g.imageSmoothingQuality = 'high'
    g.drawImage(bitmap, Math.round((cw - w) / 2), Math.round((ch - h) / 2), w, h)
    const out = await canvas.convertToBlob({ type: 'image/jpeg', quality: COPY_QUALITY })
    if (out.size > MAX_SEND_BYTES) return { ok: false }
    return { ok: true, copy: toBase64(new Uint8Array(await out.arrayBuffer())) }
  } catch {
    return { ok: false }
  } finally {
    bitmap?.close()
  }
}

/** A photo waiting for the press, with its preview URL; none where the DOM can't make one. */
export interface Staged {
  file: File
  url: string | null
}

/** Stages files, each with a preview URL that `release` lets go. */
export const stagedOf = (files: readonly File[]): Staged[] =>
  files.map((file) => ({
    file,
    url: typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : null,
  }))

export function release(staged: readonly Staged[]): void {
  for (const s of staged) if (s.url !== null) URL.revokeObjectURL(s.url)
}

/** Sends one kept photo to the chat and answers the line to show. Never throws. */
export async function sendToTelegram(
  blob: Blob,
  id: string,
  call: (input: { id: string; copy?: string }) => Promise<{ status: SendStatus }>,
): Promise<{ sent: boolean; line: string }> {
  try {
    const made = await telegramCopy(blob)
    if (!made.ok) {
      return {
        sent: false,
        line: "Telegram can't take this photo as it is, and a copy couldn't be made here.",
      }
    }
    const { status } = await call({ id, ...(made.copy === undefined ? {} : { copy: made.copy }) })
    return { sent: status === 'sent', line: sentLine(status) }
  } catch (err) {
    return { sent: false, line: `Couldn't send it: ${messageOf(err)}` }
  }
}

const photos = (n: number) => (n === 1 ? '1 photo' : `${String(n)} photos`)

/**
 * The photos waiting to be added: a preview of each, then the owner's press. `onDone` gets the
 * one line that says what happened.
 */
export function AddStep(props: {
  staged: readonly Staged[]
  /** How many more images were chosen than MAX_STAGED: left out, and said so. */
  leftOut: number
  onDone: (note: string) => void
  onCancel: () => void
}) {
  const files = props.staged.map((s) => s.file)
  const keep = useAction(add, { invalidates: [list] })
  const toChat = useAction(send)
  const [busy, setBusy] = useState<string | null>(null)
  const run = async (sending: boolean) => {
    let kept = 0
    let known = 0
    let sent = 0
    const problems: string[] = []
    for (const [i, f] of files.entries()) {
      const nth = files.length === 1 ? '' : ` ${String(i + 1)} of ${String(files.length)}`
      setBusy(`Keeping${nth}…`)
      if (f.size > MAX_ADD_BYTES) {
        problems.push(`${f.name} is over 20 MB.`)
        continue
      }
      let id: string
      try {
        const size = await sizeOf(f)
        const got = await keep.mutateAsync({
          data: toBase64(new Uint8Array(await f.arrayBuffer())),
          width: size?.width ?? 0,
          height: size?.height ?? 0,
        })
        id = got.id
        if (got.added) kept += 1
        else known += 1
      } catch (err) {
        problems.push(`Couldn't keep ${f.name}: ${messageOf(err)}`)
        continue
      }
      if (!sending) continue
      setBusy(`Sending${nth}…`)
      const went = await sendToTelegram(f, id, toChat.mutateAsync)
      if (went.sent) sent += 1
      else problems.push(went.line)
    }
    const n = files.length
    let head: string
    if (sending && sent === n) {
      head =
        n === 1
          ? 'Sent to Telegram, and kept here.'
          : `${photos(n)} sent to Telegram, and kept here.`
    } else if (sending && n === 1) {
      // One photo that didn't go: whether it is here, then why it didn't go (the problem's line).
      head = kept + known === 1 ? 'Kept here.' : ''
    } else if (sending) {
      head = `${String(sent)} of ${photos(n)} sent to Telegram; ${String(kept + known)} kept here.`
    } else if (kept === n) {
      head = n === 1 ? 'Kept.' : `${photos(n)} kept.`
    } else if (n === 1 && known === 1) {
      head = 'That photo is here already.'
    } else {
      const already = known === 0 ? '' : `, ${String(known)} here already`
      head = `${String(kept)} of ${photos(n)} kept${already}.`
    }
    props.onDone([head, ...new Set(problems)].filter((line) => line !== '').join(' '))
  }

  const working = busy !== null
  return (
    <section aria-label="Add photos" style={{ display: 'grid', gap: 8 }}>
      <strong style={{ fontSize: 14 }}>Add {photos(files.length)}</strong>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6 }}>
        {files.map((f, i) => {
          const url = props.staged[i]?.url ?? null
          const style: CSSProperties = {
            width: '100%',
            aspectRatio: '1',
            objectFit: 'cover',
            borderRadius: 6,
            display: 'block',
            background: 'var(--wb-control-bg)',
          }
          return url === null ? (
            <div key={i} style={style} />
          ) : (
            <img key={i} src={url} alt={f.name} style={style} />
          )
        })}
      </div>
      {props.leftOut === 0 ? null : (
        <p style={{ margin: 0, fontSize: 12 }}>
          Only the first {String(MAX_STAGED)} are added; {String(props.leftOut)} more{' '}
          {props.leftOut === 1 ? 'was' : 'were'} left out.
        </p>
      )}
      <p style={{ ...muted, margin: 0 }}>
        Send to Telegram keeps {files.length === 1 ? 'it' : 'them'} here and puts{' '}
        {files.length === 1 ? 'it' : 'them'} in the chat, where your phone can save{' '}
        {files.length === 1 ? 'it' : 'them'}.
      </p>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <Button variant="primary" disabled={working} onClick={() => void run(true)}>
          Send to Telegram
        </Button>
        <Button disabled={working} onClick={() => void run(false)}>
          Just keep {files.length === 1 ? 'it' : 'them'}
        </Button>
        <Button disabled={working} onClick={props.onCancel}>
          Cancel
        </Button>
      </div>
      {busy === null ? null : (
        <p role="status" style={{ margin: 0, fontSize: 12 }}>
          {busy}
        </p>
      )}
    </section>
  )
}
